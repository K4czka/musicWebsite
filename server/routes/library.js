import { Router } from 'express';
import { db } from '../db.js';
import { requireUser } from '../auth.js';
import { VISIBLE, TRACK_SELECT, serializeTrack, playlistSummaries, findVisibleTrack } from '../queries.js';
import { HttpError, toId, cleanText } from '../util.js';

const router = Router();
router.use(requireUser);

// ---- Ulubione ----

router.get('/likes', (req, res) => {
  const tracks = db
    .prepare(`${TRACK_SELECT} JOIN likes l ON l.track_id = t.id
              WHERE l.user_id = ? AND ${VISIBLE}
              ORDER BY l.created_at DESC, l.rowid DESC`)
    .all(req.user.id)
    .map(serializeTrack);
  res.json(tracks);
});

router.put('/likes/:trackId', (req, res) => {
  const trackId = toId(req.params.trackId);
  if (!findVisibleTrack(trackId, req.user)) throw new HttpError(404, 'Nie znaleziono utworu');
  db.prepare('INSERT OR IGNORE INTO likes (user_id, track_id) VALUES (?, ?)').run(req.user.id, trackId);
  res.json({ liked: true });
});

router.delete('/likes/:trackId', (req, res) => {
  const trackId = toId(req.params.trackId);
  db.prepare('DELETE FROM likes WHERE user_id = ? AND track_id = ?').run(req.user.id, trackId);
  res.json({ liked: false });
});

// ---- Playlisty ----

function ownPlaylist(req) {
  const id = toId(req.params.id);
  const playlist = db.prepare('SELECT * FROM playlists WHERE id = ? AND user_id = ?').get(id, req.user.id);
  if (!playlist) throw new HttpError(404, 'Nie znaleziono playlisty');
  return playlist;
}

function addTrack(playlistId, trackId) {
  const dup = db.prepare('SELECT 1 FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?').get(playlistId, trackId);
  if (dup) throw new HttpError(409, 'Ten utwór już jest na tej playliście');
  const { pos } = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS pos FROM playlist_tracks WHERE playlist_id = ?').get(playlistId);
  db.prepare('INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)').run(playlistId, trackId, pos);
}

router.get('/playlists', (req, res) => {
  res.json(playlistSummaries(req.user.id));
});

router.post('/playlists', (req, res) => {
  const name = cleanText(req.body?.name, { max: 100, field: 'Nazwa' }) || 'Moja playlista';
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM playlists WHERE user_id = ?').get(req.user.id);
  if (count >= 200) throw new HttpError(400, 'Osiągnięto limit playlist');
  const { lastInsertRowid } = db.prepare('INSERT INTO playlists (user_id, name) VALUES (?, ?)').run(req.user.id, name);
  if (req.body?.trackId) {
    const trackId = toId(req.body.trackId);
    if (findVisibleTrack(trackId, req.user)) addTrack(lastInsertRowid, trackId);
  }
  res.status(201).json({ id: lastInsertRowid, name, playlists: playlistSummaries(req.user.id) });
});

router.get('/playlists/:id', (req, res) => {
  const playlist = ownPlaylist(req);
  const tracks = db
    .prepare(`SELECT pt.id AS entry_id, x.* FROM playlist_tracks pt
              JOIN (${TRACK_SELECT}) x ON x.id = pt.track_id
              WHERE pt.playlist_id = ? AND x.visible
              ORDER BY pt.position, pt.id`)
    .all(playlist.id)
    .map(serializeTrack);
  const summary = playlistSummaries(req.user.id).find((p) => p.id === playlist.id);
  res.json({
    playlist: {
      id: playlist.id,
      name: playlist.name,
      owner: req.user.username,
      covers: summary?.covers ?? [],
      createdAt: playlist.created_at,
    },
    tracks,
  });
});

router.patch('/playlists/:id', (req, res) => {
  const playlist = ownPlaylist(req);
  const name = cleanText(req.body?.name, { max: 100, required: true, field: 'Nazwa' });
  db.prepare('UPDATE playlists SET name = ? WHERE id = ?').run(name, playlist.id);
  res.json({ ok: true, playlists: playlistSummaries(req.user.id) });
});

router.delete('/playlists/:id', (req, res) => {
  const playlist = ownPlaylist(req);
  db.prepare('DELETE FROM playlists WHERE id = ?').run(playlist.id);
  res.json({ ok: true, playlists: playlistSummaries(req.user.id) });
});

router.post('/playlists/:id/tracks', (req, res) => {
  const playlist = ownPlaylist(req);
  const trackId = toId(req.body?.trackId);
  if (!findVisibleTrack(trackId, req.user)) throw new HttpError(404, 'Nie znaleziono utworu');
  addTrack(playlist.id, trackId);
  res.status(201).json({ ok: true, playlists: playlistSummaries(req.user.id) });
});

router.delete('/playlists/:id/tracks/:entryId', (req, res) => {
  const playlist = ownPlaylist(req);
  const entryId = toId(req.params.entryId);
  db.prepare('DELETE FROM playlist_tracks WHERE id = ? AND playlist_id = ?').run(entryId, playlist.id);
  res.json({ ok: true, playlists: playlistSummaries(req.user.id) });
});

export default router;
