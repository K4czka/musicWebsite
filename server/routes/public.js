import { Router } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { db, AUDIO_DIR, normalize } from '../db.js';
import {
  VISIBLE, TRACK_SELECT, ALBUM_SELECT, ALBUM_ORDER,
  serializeTrack, serializeAlbum, publicSettings, findVisibleTrack,
} from '../queries.js';
import { HttpError, toId } from '../util.js';
import { isBotRequest } from '../auth.js';

const router = Router();

router.get('/site', (_req, res) => {
  res.json(publicSettings());
});

router.get('/artist', (_req, res) => {
  const top = db
    .prepare(`${TRACK_SELECT} WHERE ${VISIBLE} ORDER BY t.plays DESC, a.release_date DESC, t.track_number LIMIT 10`)
    .all()
    .map(serializeTrack);
  const albums = db
    .prepare(`${ALBUM_SELECT} WHERE ${VISIBLE} GROUP BY a.id HAVING track_count > 0 ORDER BY ${ALBUM_ORDER}`)
    .all()
    .map(serializeAlbum);
  const { total } = db
    .prepare(`SELECT COALESCE(SUM(t.plays), 0) AS total FROM tracks t JOIN albums a ON a.id = t.album_id WHERE ${VISIBLE}`)
    .get();
  res.json({ ...publicSettings(), top, albums, totalPlays: total });
});

router.get('/albums', (req, res) => {
  const type = ['album', 'ep', 'single'].includes(req.query.type) ? req.query.type : null;
  const rows = db
    .prepare(`${ALBUM_SELECT} WHERE ${VISIBLE} ${type ? 'AND a.type = ?' : ''}
              GROUP BY a.id HAVING track_count > 0 ORDER BY ${ALBUM_ORDER}`)
    .all(...(type ? [type] : []));
  res.json(rows.map(serializeAlbum));
});

// Zapowiedziane premiery: tylko to, co admin pozwolił pokazać przed premierą (bez utworów).
router.get('/upcoming', (_req, res) => {
  const rows = db
    .prepare(`${ALBUM_SELECT} WHERE a.status = 'published' AND a.announce = 1 AND a.publish_at > datetime('now')
              GROUP BY a.id ORDER BY a.publish_at`)
    .all();
  res.json(rows.map((row) => {
    const a = serializeAlbum(row);
    return {
      id: a.id, title: a.title, type: a.type, description: a.description,
      cover: a.cover, vinyl: a.vinyl, publishAt: a.publishAt, trackCount: a.trackCount,
    };
  }));
});

router.get('/albums/:id', (req, res) => {
  const id = toId(req.params.id);
  const row = db.prepare(`${ALBUM_SELECT} WHERE a.id = ? GROUP BY a.id`).get(id);
  if (!row || (!row.visible && req.user?.role !== 'admin')) throw new HttpError(404, 'Nie znaleziono wydania');
  const tracks = db
    .prepare(`${TRACK_SELECT} WHERE t.album_id = ? ORDER BY t.track_number, t.id`)
    .all(id)
    .map(serializeTrack);
  res.json({ album: serializeAlbum(row), tracks });
});

router.get('/tracks/:id', (req, res) => {
  const row = findVisibleTrack(toId(req.params.id), req.user);
  if (!row) throw new HttpError(404, 'Nie znaleziono utworu');
  const { lyrics } = db.prepare('SELECT lyrics FROM tracks WHERE id = ?').get(row.id);
  res.json({ ...serializeTrack(row), lyrics });
});

router.get('/tracks/:id/stream', (req, res, next) => {
  const id = toId(req.params.id);
  const row = findVisibleTrack(id, req.user);
  if (!row) throw new HttpError(404, 'Nie znaleziono utworu');
  const { file } = db.prepare('SELECT file FROM tracks WHERE id = ?').get(id);
  const filePath = path.join(AUDIO_DIR, file);
  if (!fs.existsSync(filePath)) throw new HttpError(404, 'Brak pliku audio');
  // sendFile obsługuje nagłówek Range, więc przewijanie działa bez pobierania całego pliku.
  res.sendFile(filePath, { headers: { 'Cache-Control': 'private, max-age=3600' } }, (err) => {
    if (err && !res.headersSent) next(err);
  });
});

// Liczenie odtworzeń: klient zgłasza je po ~30 s słuchania. Duplikaty z tego samego źródła są odrzucane przez 30 s.
const recentPlays = new Map();
router.post('/tracks/:id/play', (req, res) => {
  const id = toId(req.params.id);
  const row = findVisibleTrack(id, null);
  if (!row) return res.json({ counted: false });

  // Bot gra dla wielu serwerów z jednego IP — dla niego kluczem jest serwer Discord, nie adres.
  const fromBot = isBotRequest(req);
  const source = fromBot ? 'discord' : 'web';
  const key = fromBot ? `discord:${String(req.get('x-bot-guild') || '').slice(0, 32)}:${id}` : `${req.ip}:${id}`;
  const now = Date.now();
  if ((recentPlays.get(key) ?? 0) > now - 30_000) return res.json({ counted: false, plays: row.plays });
  recentPlays.set(key, now);
  if (recentPlays.size > 5000) {
    for (const [k, t] of recentPlays) if (t < now - 30_000) recentPlays.delete(k);
  }

  db.prepare('INSERT INTO plays (track_id, user_id, source) VALUES (?, ?, ?)').run(id, req.user?.id ?? null, source);
  db.prepare('UPDATE tracks SET plays = plays + 1 WHERE id = ?').run(id);
  res.json({ counted: true, plays: row.plays + 1 });
});

// Linijka tekstu z dopasowaniem; długie linijki skracane tak, żeby dopasowanie było widoczne.
function matchingLine(lyrics, q) {
  const line = String(lyrics).split(/\r?\n/).map((l) => l.trim()).find((l) => normalize(l).includes(q));
  if (!line) return '';
  const at = normalize(line).indexOf(q);
  return at > 28 ? `…${line.slice(at - 20)}` : line;
}

// Wyszukiwanie do okienka pod polem: utwory, wydania i dopasowania w tekstach.
// Puste zapytanie zwraca popularne utwory jako podpowiedzi.
router.get('/search', (req, res) => {
  const q = normalize(String(req.query.q ?? '').trim()).slice(0, 100);
  if (!q) {
    const popular = db
      .prepare(`${TRACK_SELECT} WHERE ${VISIBLE} ORDER BY t.plays DESC, t.id LIMIT 5`)
      .all()
      .map(serializeTrack);
    return res.json({ tracks: [], albums: [], lyrics: [], popular });
  }
  const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const titleMatch = `(norm(t.title) LIKE ? ESCAPE '\\' OR norm(a.title) LIKE ? ESCAPE '\\')`;
  const tracks = db
    .prepare(`${TRACK_SELECT}
              WHERE ${VISIBLE} AND ${titleMatch}
              ORDER BY (norm(t.title) LIKE ? ESCAPE '\\') DESC, t.plays DESC
              LIMIT 8`)
    .all(pattern, pattern, pattern)
    .map(serializeTrack);
  const albums = db
    .prepare(`${ALBUM_SELECT} WHERE ${VISIBLE} AND norm(a.title) LIKE ? ESCAPE '\\'
              GROUP BY a.id HAVING track_count > 0 ORDER BY ${ALBUM_ORDER} LIMIT 6`)
    .all(pattern)
    .map(serializeAlbum);
  // Utwory, które pasują tylko tekstem (te z pasującym tytułem są już wyżej).
  const lyrics = db
    .prepare(`${TRACK_SELECT.replace('SELECT', 'SELECT t.lyrics AS lyrics_text,')}
              WHERE ${VISIBLE} AND norm(t.lyrics) LIKE ? ESCAPE '\\' AND NOT ${titleMatch}
              ORDER BY t.plays DESC LIMIT 6`)
    .all(pattern, pattern, pattern)
    .map((row) => ({ ...serializeTrack(row), line: matchingLine(row.lyrics_text, q) }));
  res.json({ tracks, albums, lyrics });
});

export default router;
