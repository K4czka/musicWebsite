import { Router } from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import path from 'node:path';
import { db, transaction, AUDIO_DIR, COVER_DIR, IMAGE_DIR, VINYL_DIR } from '../db.js';
import { requireAdmin, hashPassword, newToken, sha256 } from '../auth.js';
import { validateUsername, validatePassword } from './auth.js';
import {
  VISIBLE, TRACK_SELECT, ALBUM_SELECT, ALBUM_ORDER,
  serializeTrack, serializeAlbum, getSettings, publicSettings, coverUrl,
} from '../queries.js';
import {
  HttpError, toId, cleanText, toSqlDateTime, fromSqlDateTime, isDateOnly, unlinkQuiet, localDateString,
} from '../util.js';

const router = Router();
router.use(requireAdmin);

// ---- Przesyłanie plików ----

const AUDIO_EXT = new Set(['.mp3', '.wav', '.ogg', '.oga', '.opus', '.flac', '.m4a', '.aac', '.webm']);
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
const FIELD_CONFIG = {
  audio: { dir: AUDIO_DIR, ext: AUDIO_EXT, label: 'audio (mp3, wav, ogg, flac, m4a, aac, opus)' },
  cover: { dir: COVER_DIR, ext: IMAGE_EXT, label: 'obrazu (jpg, png, webp, gif)' },
  image: { dir: IMAGE_DIR, ext: IMAGE_EXT, label: 'obrazu (jpg, png, webp, gif)' },
  vinyl: { dir: VINYL_DIR, ext: IMAGE_EXT, label: 'naklejki winyla (png, webp, jpg, gif)' },
};

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, file, cb) => cb(null, FIELD_CONFIG[file.fieldname].dir),
    filename: (_req, file, cb) => cb(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 300 * 1024 * 1024, files: 2 },
  fileFilter: (_req, file, cb) => {
    const config = FIELD_CONFIG[file.fieldname];
    if (!config) return cb(new HttpError(400, 'Nieoczekiwany plik'));
    const ext = path.extname(file.originalname).toLowerCase();
    if (!config.ext.has(ext)) return cb(new HttpError(400, `Nieobsługiwany format pliku ${config.label}`));
    cb(null, true);
  },
});

const albumUpload = upload.fields([{ name: 'cover', maxCount: 1 }, { name: 'vinyl', maxCount: 1 }]);
const settingsUpload = upload.fields([{ name: 'image', maxCount: 1 }, { name: 'vinyl', maxCount: 1 }]);
const uploaded = (req, field) => req.files?.[field]?.[0] ?? null;

// Usuwa właśnie wgrane pliki, jeśli żądanie zakończyło się błędem.
function withUploadCleanup(handler) {
  return (req, res, next) => {
    try {
      handler(req, res, next);
    } catch (err) {
      if (req.file) unlinkQuiet(req.file.path);
      for (const files of Object.values(req.files ?? {})) files.forEach((f) => unlinkQuiet(f.path));
      next(err);
    }
  };
}

// ---- Wydania (albumy / EP / single) ----

function readAlbumFields(body, { partial = false } = {}) {
  const fields = {};
  if (!partial || body.title !== undefined) {
    fields.title = cleanText(body.title, { max: 200, required: true, field: 'Tytuł' });
  }
  if (!partial || body.type !== undefined) {
    if (!['album', 'ep', 'single'].includes(body.type)) throw new HttpError(400, 'Nieprawidłowy typ wydania');
    fields.type = body.type;
  }
  if (!partial || body.description !== undefined) {
    fields.description = cleanText(body.description, { max: 5000, field: 'Opis' });
  }
  if (!partial || body.releaseDate !== undefined) {
    const date = String(body.releaseDate ?? '').trim();
    if (date && !isDateOnly(date)) throw new HttpError(400, 'Nieprawidłowa data wydania');
    fields.release_date = date || null;
  }
  if (!partial || body.visibility !== undefined) {
    const visibility = body.visibility ?? 'draft';
    if (visibility === 'draft') {
      fields.status = 'draft';
      fields.publish_at = null;
    } else if (visibility === 'published') {
      fields.status = 'published';
      fields.publish_at = null;
    } else if (visibility === 'scheduled') {
      if (!body.publishAt) throw new HttpError(400, 'Podaj datę i godzinę premiery');
      fields.status = 'published';
      fields.publish_at = toSqlDateTime(body.publishAt);
    } else {
      throw new HttpError(400, 'Nieprawidłowa widoczność');
    }
  }
  // Czy słuchacze widzą zapowiedź zaplanowanej premiery na stronie głównej.
  if (!partial || body.announce !== undefined) {
    fields.announce = body.announce === '1' || body.announce === true ? 1 : 0;
  }
  return fields;
}

function getAlbumRow(id) {
  const row = db.prepare(`${ALBUM_SELECT} WHERE a.id = ? GROUP BY a.id`).get(id);
  if (!row) throw new HttpError(404, 'Nie znaleziono wydania');
  return row;
}

function albumWithTracks(id) {
  const album = serializeAlbum(getAlbumRow(id));
  const tracks = db
    .prepare(`SELECT t.*, a.title AS album_title, a.type AS album_type, a.cover AS album_cover,
                     a.vinyl AS album_vinyl, (t.lyrics <> '') AS has_lyrics
              FROM tracks t JOIN albums a ON a.id = t.album_id
              WHERE t.album_id = ? ORDER BY t.track_number, t.id`)
    .all(id)
    .map((row) => ({ ...serializeTrack(row), lyrics: row.lyrics }));
  return { album, tracks };
}

router.get('/albums', (_req, res) => {
  const rows = db.prepare(`${ALBUM_SELECT} GROUP BY a.id ORDER BY ${ALBUM_ORDER}`).all();
  res.json(rows.map(serializeAlbum));
});

router.get('/albums/:id', (req, res) => {
  res.json(albumWithTracks(toId(req.params.id)));
});

router.post('/albums', albumUpload, withUploadCleanup((req, res) => {
  const fields = readAlbumFields(req.body);
  if (!fields.release_date) {
    fields.release_date = fields.publish_at ? fields.publish_at.slice(0, 10) : localDateString(new Date());
  }
  fields.cover = uploaded(req, 'cover')?.filename ?? null;
  fields.vinyl = uploaded(req, 'vinyl')?.filename ?? null;
  const keys = Object.keys(fields);
  const { lastInsertRowid } = db
    .prepare(`INSERT INTO albums (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`)
    .run(...keys.map((k) => fields[k]));
  res.status(201).json(albumWithTracks(lastInsertRowid));
}));

router.patch('/albums/:id', albumUpload, withUploadCleanup((req, res) => {
  const id = toId(req.params.id);
  const existing = getAlbumRow(id);
  const fields = readAlbumFields(req.body, { partial: true });
  const oldFiles = [];
  const cover = uploaded(req, 'cover');
  if (cover || req.body.removeCover === '1') {
    fields.cover = cover?.filename ?? null;
    if (existing.cover) oldFiles.push(path.join(COVER_DIR, existing.cover));
  }
  const vinyl = uploaded(req, 'vinyl');
  if (vinyl || req.body.removeVinyl === '1') {
    fields.vinyl = vinyl?.filename ?? null;
    if (existing.vinyl) oldFiles.push(path.join(VINYL_DIR, existing.vinyl));
  }
  const keys = Object.keys(fields);
  if (keys.length) {
    transaction(() => {
      db.prepare(`UPDATE albums SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
        .run(...keys.map((k) => fields[k]), id);
      // Zmiana tytułu singla zmienia też tytuł jego utworu (jeśli nazywał się tak jak singiel).
      const type = fields.type ?? existing.type;
      if (type === 'single' && fields.title !== undefined && fields.title !== existing.title) {
        db.prepare('UPDATE tracks SET title = ? WHERE album_id = ? AND title = ?').run(fields.title, id, existing.title);
      }
    });
  }
  oldFiles.forEach(unlinkQuiet);
  res.json(albumWithTracks(id));
}));

router.delete('/albums/:id', (req, res) => {
  const id = toId(req.params.id);
  const album = getAlbumRow(id);
  const files = db.prepare('SELECT file FROM tracks WHERE album_id = ?').all(id);
  db.prepare('DELETE FROM albums WHERE id = ?').run(id);
  for (const { file } of files) unlinkQuiet(path.join(AUDIO_DIR, file));
  if (album.cover) unlinkQuiet(path.join(COVER_DIR, album.cover));
  if (album.vinyl) unlinkQuiet(path.join(VINYL_DIR, album.vinyl));
  res.json({ ok: true });
});

router.put('/albums/:id/order', (req, res) => {
  const id = toId(req.params.id);
  getAlbumRow(id);
  const ids = Array.isArray(req.body?.trackIds) ? req.body.trackIds.map(Number) : [];
  const current = db.prepare('SELECT id FROM tracks WHERE album_id = ?').all(id).map((r) => r.id);
  if (ids.length !== current.length || !current.every((tid) => ids.includes(tid))) {
    throw new HttpError(400, 'Lista utworów się nie zgadza — odśwież stronę');
  }
  const update = db.prepare('UPDATE tracks SET track_number = ? WHERE id = ? AND album_id = ?');
  transaction(() => ids.forEach((tid, i) => update.run(i + 1, tid, id)));
  res.json(albumWithTracks(id));
});

// ---- Utwory ----

router.post('/albums/:id/tracks', upload.single('audio'), withUploadCleanup((req, res) => {
  const albumId = toId(req.params.id);
  const album = getAlbumRow(albumId);
  if (!req.file) throw new HttpError(400, 'Wybierz plik audio');
  // W singlu utwór nazywa się tak jak singiel; w albumach i EP tytuł jest z nazwy pliku.
  const title = album.type === 'single'
    ? album.title
    : cleanText(req.body.title, { max: 200, field: 'Tytuł' }) ||
      path.parse(req.file.originalname).name.slice(0, 200) || 'Bez tytułu';
  const duration = Math.max(0, Number(req.body.duration) || 0);
  const lyrics = cleanText(req.body.lyrics, { max: 20000, field: 'Tekst' });
  const { next } = db.prepare('SELECT COALESCE(MAX(track_number), 0) + 1 AS next FROM tracks WHERE album_id = ?').get(albumId);
  const { lastInsertRowid } = db
    .prepare('INSERT INTO tracks (album_id, title, track_number, duration, file, lyrics) VALUES (?, ?, ?, ?, ?, ?)')
    .run(albumId, title, next, duration, req.file.filename, lyrics);
  res.status(201).json({ id: lastInsertRowid, ...albumWithTracks(albumId) });
}));

router.patch('/tracks/:id', (req, res) => {
  const id = toId(req.params.id);
  const track = db.prepare('SELECT * FROM tracks WHERE id = ?').get(id);
  if (!track) throw new HttpError(404, 'Nie znaleziono utworu');
  const fields = {};
  if (req.body?.title !== undefined) fields.title = cleanText(req.body.title, { max: 200, required: true, field: 'Tytuł' });
  if (req.body?.lyrics !== undefined) fields.lyrics = cleanText(req.body.lyrics, { max: 20000, field: 'Tekst' });
  if (req.body?.duration !== undefined) fields.duration = Math.max(0, Number(req.body.duration) || 0);
  const keys = Object.keys(fields);
  if (keys.length) {
    db.prepare(`UPDATE tracks SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map((k) => fields[k]), id);
  }
  res.json(albumWithTracks(track.album_id));
});

router.delete('/tracks/:id', (req, res) => {
  const id = toId(req.params.id);
  const track = db.prepare('SELECT * FROM tracks WHERE id = ?').get(id);
  if (!track) throw new HttpError(404, 'Nie znaleziono utworu');
  transaction(() => {
    db.prepare('DELETE FROM tracks WHERE id = ?').run(id);
    const rest = db.prepare('SELECT id FROM tracks WHERE album_id = ? ORDER BY track_number, id').all(track.album_id);
    const update = db.prepare('UPDATE tracks SET track_number = ? WHERE id = ?');
    rest.forEach((r, i) => update.run(i + 1, r.id));
  });
  unlinkQuiet(path.join(AUDIO_DIR, track.file));
  res.json(albumWithTracks(track.album_id));
});

// ---- Statystyki ----

router.get('/stats', (_req, res) => {
  const one = (sql, ...params) => Object.values(db.prepare(sql).get(...params))[0];

  const totals = {
    playsAllTime: one('SELECT COALESCE(SUM(plays), 0) FROM tracks'),
    plays30: one(`SELECT COUNT(*) FROM plays WHERE played_at >= datetime('now', '-30 days')`),
    plays7: one(`SELECT COUNT(*) FROM plays WHERE played_at >= datetime('now', '-7 days')`),
    discord30: one(`SELECT COUNT(*) FROM plays WHERE source = 'discord' AND played_at >= datetime('now', '-30 days')`),
    playsPrev30: one(`SELECT COUNT(*) FROM plays WHERE played_at >= datetime('now', '-60 days') AND played_at < datetime('now', '-30 days')`),
    listeners: one(`SELECT COUNT(*) FROM users WHERE role = 'user'`),
    newListeners30: one(`SELECT COUNT(*) FROM users WHERE role = 'user' AND created_at >= datetime('now', '-30 days')`),
    likes: one('SELECT COUNT(*) FROM likes'),
    tracks: one('SELECT COUNT(*) FROM tracks'),
    releases: one('SELECT COUNT(*) FROM albums'),
    drafts: one(`SELECT COUNT(*) FROM albums WHERE status = 'draft'`),
  };

  // Odtworzenia dzień po dniu (czas lokalny serwera), ostatnie 30 dni.
  const dailyRows = db
    .prepare(`SELECT date(played_at, 'localtime') AS day, COUNT(*) AS n FROM plays
              WHERE played_at >= datetime('now', 'localtime', 'start of day', '-29 days', 'utc')
              GROUP BY day`)
    .all();
  const byDay = new Map(dailyRows.map((r) => [r.day, r.n]));
  const daily = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const day = localDateString(d);
    daily.push({ day, plays: byDay.get(day) ?? 0 });
  }

  const topRecent = db
    .prepare(`SELECT t.id, t.title, a.title AS album_title, a.cover AS album_cover, COUNT(p.id) AS n
              FROM plays p JOIN tracks t ON t.id = p.track_id JOIN albums a ON a.id = t.album_id
              WHERE p.played_at >= datetime('now', '-30 days')
              GROUP BY t.id ORDER BY n DESC, t.title LIMIT 10`)
    .all()
    .map((r) => ({ id: r.id, title: r.title, albumTitle: r.album_title, cover: coverUrl(r.album_cover), plays: r.n }));

  const topAllTime = db
    .prepare(`${TRACK_SELECT} WHERE t.plays > 0 ORDER BY t.plays DESC, t.title LIMIT 10`)
    .all()
    .map(serializeTrack);

  const upcoming = db
    .prepare(`${ALBUM_SELECT} WHERE a.status = 'published' AND a.publish_at > datetime('now')
              GROUP BY a.id ORDER BY a.publish_at`)
    .all()
    .map(serializeAlbum);

  const releases = db
    .prepare(`${ALBUM_SELECT} GROUP BY a.id ORDER BY total_plays DESC, ${ALBUM_ORDER} LIMIT 10`)
    .all()
    .map(serializeAlbum);

  // Kiedy słuchają: dzień tygodnia (0 = niedziela) × godzina, ostatnie 30 dni, czas lokalny.
  const heatmap = db
    .prepare(`SELECT CAST(strftime('%w', played_at, 'localtime') AS INTEGER) AS dow,
                     CAST(strftime('%H', played_at, 'localtime') AS INTEGER) AS hour,
                     COUNT(*) AS n
              FROM plays WHERE played_at >= datetime('now', '-30 days')
              GROUP BY dow, hour`)
    .all();

  // Udział typów wydań w odtworzeniach: od początku (licznik utworów) i w ostatnich 30 dniach.
  const byTypeAllTime = db
    .prepare(`SELECT a.type, COALESCE(SUM(t.plays), 0) AS n FROM tracks t JOIN albums a ON a.id = t.album_id GROUP BY a.type`)
    .all();
  const byType30 = db
    .prepare(`SELECT a.type, COUNT(*) AS n FROM plays p
              JOIN tracks t ON t.id = p.track_id JOIN albums a ON a.id = t.album_id
              WHERE p.played_at >= datetime('now', '-30 days') GROUP BY a.type`)
    .all();

  // Skąd słuchają (ostatnie 30 dni): strona vs bot Discord.
  const sources = db
    .prepare(`SELECT source, COUNT(*) AS n FROM plays WHERE played_at >= datetime('now', '-30 days') GROUP BY source`)
    .all();

  res.json({
    totals, daily, topRecent, topAllTime, upcoming, releases,
    heatmap,
    sources,
    byType: { allTime: byTypeAllTime, last30: byType30 },
    premieres: premiereStats(),
  });
});

// ---- Premiery: wydania opublikowane w ostatnich 14 dniach ----
const PREMIERE_DAYS = 14;

function premiereStats() {
  // Moment premiery: zaplanowana godzina publikacji albo początek dnia wydania (czas lokalny).
  const rows = db
    .prepare(`${ALBUM_SELECT}
              WHERE ${VISIBLE}
                AND COALESCE(a.publish_at, datetime(a.release_date, 'utc'))
                    >= datetime('now', 'localtime', 'start of day', '-${PREMIERE_DAYS - 1} days', 'utc')
              GROUP BY a.id
              ORDER BY COALESCE(a.publish_at, datetime(a.release_date, 'utc')) DESC`)
    .all();

  const one = (sql, ...params) => Object.values(db.prepare(sql).get(...params))[0];

  return rows.map((row) => {
    const start = one(`SELECT COALESCE(?, datetime(?, 'utc'))`, row.publish_at, row.release_date);
    const startDay = one(`SELECT date(?, 'localtime')`, start);

    const dailyRows = db
      .prepare(`SELECT date(p.played_at, 'localtime') AS day, COUNT(*) AS n
                FROM plays p JOIN tracks t ON t.id = p.track_id
                WHERE t.album_id = ? AND p.played_at >= ?
                GROUP BY day`)
      .all(row.id, start);
    const byDay = new Map(dailyRows.map((r) => [r.day, r.n]));
    const daily = [];
    const today = localDateString(new Date());
    for (let d = new Date(`${startDay}T12:00:00`); localDateString(d) <= today; d.setDate(d.getDate() + 1)) {
      const day = localDateString(d);
      daily.push({ day, plays: byDay.get(day) ?? 0 });
    }

    const plays = daily.reduce((sum, d) => sum + d.plays, 0);
    const allPlays = one('SELECT COUNT(*) FROM plays WHERE played_at >= ?', start);
    const tracks = db
      .prepare(`SELECT t.id, t.title, t.track_number, COUNT(p.id) AS n
                FROM tracks t LEFT JOIN plays p ON p.track_id = t.id AND p.played_at >= ?
                WHERE t.album_id = ? GROUP BY t.id ORDER BY t.track_number, t.id`)
      .all(start, row.id)
      .map((t) => ({ id: t.id, title: t.title, trackNumber: t.track_number, plays: t.n }));

    return {
      album: serializeAlbum(row),
      start: fromSqlDateTime(start),
      day: daily.length, // który to dzień od premiery (1 = dzień premiery)
      daily,
      tracks,
      plays,
      perDay: daily.length ? plays / daily.length : 0,
      share: allPlays ? plays / allPlays : 0,
      listeners: one(`SELECT COUNT(DISTINCT p.user_id) FROM plays p JOIN tracks t ON t.id = p.track_id
                      WHERE t.album_id = ? AND p.played_at >= ? AND p.user_id IS NOT NULL`, row.id, start),
      likes: one(`SELECT COUNT(*) FROM likes l JOIN tracks t ON t.id = l.track_id
                  WHERE t.album_id = ? AND l.created_at >= ?`, row.id, start),
    };
  });
}

// ---- Ustawienia strony ----

router.get('/settings', (_req, res) => {
  res.json(publicSettings());
});

router.patch('/settings', settingsUpload, withUploadCleanup((req, res) => {
  const current = getSettings();
  const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  if (req.body.name !== undefined) {
    set.run('artist_name', cleanText(req.body.name, { max: 100, required: true, field: 'Nazwa artysty' }));
  }
  if (req.body.accent !== undefined) {
    if (!/^#[0-9a-f]{6}$/i.test(req.body.accent)) throw new HttpError(400, 'Nieprawidłowy kolor');
    set.run('accent', req.body.accent.toLowerCase());
  }
  if (req.body.welcomeTitle !== undefined) {
    set.run('welcome_title', cleanText(req.body.welcomeTitle, { max: 120, field: 'Tytuł powitania' }));
  }
  if (req.body.welcomeText !== undefined) {
    set.run('welcome_text', cleanText(req.body.welcomeText, { max: 600, field: 'Tekst powitania' }));
  }
  const image = uploaded(req, 'image');
  if (image || req.body.removeImage === '1') {
    set.run('artist_image', image?.filename ?? '');
    if (current.artist_image) unlinkQuiet(path.join(IMAGE_DIR, current.artist_image));
  }
  const vinyl = uploaded(req, 'vinyl');
  if (vinyl || req.body.removeVinyl === '1') {
    set.run('vinyl_default', vinyl?.filename ?? '');
    if (current.vinyl_default) unlinkQuiet(path.join(VINYL_DIR, current.vinyl_default));
  }
  res.json(publicSettings());
}));

// ---- Użytkownicy (strona prywatna: konta tylko od admina albo z zaproszenia) ----

const INVITE_DAYS = 7;
const RESET_HOURS = 24;

function listUsers(meId) {
  return db.prepare(`
    SELECT u.id, u.username, u.role, u.created_at, u.last_seen_at, u.blocked_at,
           (SELECT COUNT(*) FROM plays p WHERE p.user_id = u.id) AS plays,
           (SELECT COUNT(*) FROM likes l WHERE l.user_id = u.id) AS likes,
           (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > datetime('now')) AS sessions,
           (SELECT MAX(g.created_at) FROM logins g WHERE g.user_id = u.id AND g.event IN ('login', 'invite', 'reset')) AS last_login
    FROM users u
    ORDER BY u.role = 'admin' DESC, u.username COLLATE NOCASE
  `).all().map((u) => ({
    id: u.id,
    username: u.username,
    role: u.role,
    me: u.id === meId,
    createdAt: fromSqlDateTime(u.created_at),
    lastSeenAt: fromSqlDateTime(u.last_seen_at),
    lastLoginAt: fromSqlDateTime(u.last_login),
    blocked: Boolean(u.blocked_at),
    plays: u.plays,
    likes: u.likes,
    sessions: u.sessions,
  }));
}

function getUser(id) {
  const user = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(id);
  if (!user) throw new HttpError(404, 'Nie znaleziono użytkownika');
  return user;
}

router.get('/users', (req, res) => {
  res.json(listUsers(req.user.id));
});

// Ręczne konto: admin wpisuje login i hasło startowe.
router.post('/users', (req, res) => {
  const username = validateUsername(req.body?.username);
  const password = validatePassword(req.body?.password);
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
    throw new HttpError(409, 'Ta nazwa użytkownika jest już zajęta');
  }
  db.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)').run(username, hashPassword(password));
  res.status(201).json(listUsers(req.user.id));
});

router.patch('/users/:id', (req, res) => {
  const user = getUser(toId(req.params.id));
  if (req.body?.blocked !== undefined) {
    if (user.id === req.user.id) throw new HttpError(400, 'Nie możesz zablokować samego siebie');
    if (req.body.blocked) {
      db.prepare(`UPDATE users SET blocked_at = datetime('now') WHERE id = ?`).run(user.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id); // wylogowanie ze wszystkich urządzeń
    } else {
      db.prepare('UPDATE users SET blocked_at = NULL WHERE id = ?').run(user.id);
    }
  }
  if (req.body?.password !== undefined) {
    const password = validatePassword(req.body.password);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), user.id);
    // Nowe hasło wylogowuje inne urządzenia (oprócz bieżącego, gdy admin zmienia własne).
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND user_id != ?').run(user.id, req.user.id);
  }
  res.json(listUsers(req.user.id));
});

router.delete('/users/:id', (req, res) => {
  const user = getUser(toId(req.params.id));
  if (user.id === req.user.id) throw new HttpError(400, 'Nie możesz usunąć własnego konta');
  // Kaskadowo znikają sesje, polubienia i playlisty; odsłuchy zostają w statystykach bez właściciela.
  db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  res.json(listUsers(req.user.id));
});

// Link do ustawienia nowego hasła (jednorazowy, ważny 24 h). Token widać tylko w tej odpowiedzi.
router.post('/users/:id/reset', (req, res) => {
  const user = getUser(toId(req.params.id));
  const token = newToken();
  db.prepare(`INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', '+${RESET_HOURS} hours'))`)
    .run(sha256(token), user.id);
  res.status(201).json({ token, username: user.username, hours: RESET_HOURS });
});

// ---- Zaproszenia ----

function listInvites() {
  return db.prepare(`
    SELECT i.*, u.username AS used_by_name,
           (i.expires_at <= datetime('now')) AS expired
    FROM invites i LEFT JOIN users u ON u.id = i.used_by
    ORDER BY i.created_at DESC, i.id DESC
    LIMIT 50
  `).all().map((i) => ({
    id: i.id,
    note: i.note,
    createdAt: fromSqlDateTime(i.created_at),
    expiresAt: fromSqlDateTime(i.expires_at),
    usedAt: fromSqlDateTime(i.used_at),
    usedBy: i.used_by_name,
    status: i.used_at ? 'used' : i.revoked_at ? 'revoked' : i.expired ? 'expired' : 'active',
  }));
}

router.get('/invites', (_req, res) => {
  res.json(listInvites());
});

router.post('/invites', (req, res) => {
  const note = cleanText(req.body?.note, { max: 80, field: 'Notatka' });
  const token = newToken();
  db.prepare(`INSERT INTO invites (token_hash, note, created_by, expires_at) VALUES (?, ?, ?, datetime('now', '+${INVITE_DAYS} days'))`)
    .run(sha256(token), note, req.user.id);
  // Pełny link składa przeglądarka (zna adres strony); w bazie jest tylko skrót tokenu.
  res.status(201).json({ token, days: INVITE_DAYS, invites: listInvites() });
});

router.delete('/invites/:id', (req, res) => {
  const id = toId(req.params.id);
  db.prepare(`UPDATE invites SET revoked_at = datetime('now') WHERE id = ? AND used_at IS NULL`).run(id);
  res.json(listInvites());
});

// ---- Historia logowań ----

router.get('/logins', (req, res) => {
  const userId = req.query.user ? toId(req.query.user) : null;
  const rows = db.prepare(`
    SELECT g.*, u.username AS current_name FROM logins g LEFT JOIN users u ON u.id = g.user_id
    ${userId ? 'WHERE g.user_id = ?' : ''}
    ORDER BY g.created_at DESC, g.id DESC LIMIT 100
  `).all(...(userId ? [userId] : []));
  res.json(rows.map((g) => ({
    id: g.id,
    userId: g.user_id,
    username: g.current_name || g.username,
    event: g.event,
    ip: g.ip,
    userAgent: g.user_agent,
    at: fromSqlDateTime(g.created_at),
  })));
});

export default router;
