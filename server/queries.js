import { db } from './db.js';
import { fromSqlDateTime } from './util.js';

// Wydanie jest publiczne, gdy jest opublikowane i (opcjonalna) data premiery już minęła.
export const VISIBLE = `(a.status = 'published' AND (a.publish_at IS NULL OR a.publish_at <= datetime('now')))`;

export const TRACK_SELECT = `
  SELECT t.id, t.title, t.duration, t.plays, t.track_number, t.album_id,
         a.title AS album_title, a.type AS album_type, a.cover AS album_cover, a.vinyl AS album_vinyl,
         (t.lyrics <> '') AS has_lyrics, ${VISIBLE} AS visible
  FROM tracks t
  JOIN albums a ON a.id = t.album_id
`;

export const ALBUM_SELECT = `
  SELECT a.*, ${VISIBLE} AS visible,
         (SELECT ft.id FROM tracks ft WHERE ft.album_id = a.id ORDER BY ft.track_number, ft.id LIMIT 1) AS first_track_id,
         COUNT(t.id) AS track_count,
         COALESCE(SUM(t.duration), 0) AS total_duration,
         COALESCE(SUM(t.plays), 0) AS total_plays
  FROM albums a
  LEFT JOIN tracks t ON t.album_id = a.id
`;

export const ALBUM_ORDER = `COALESCE(a.release_date, date(a.created_at)) DESC, a.id DESC`;

export const coverUrl = (file) => (file ? `/uploads/covers/${file}` : null);
export const imageUrl = (file) => (file ? `/uploads/images/${file}` : null);
export const vinylUrl = (file) => (file ? `/uploads/vinyl/${file}` : null);

export function serializeTrack(row) {
  return {
    id: row.id,
    title: row.title,
    duration: row.duration,
    plays: row.plays,
    trackNumber: row.track_number,
    albumId: row.album_id,
    albumTitle: row.album_title,
    albumType: row.album_type,
    cover: coverUrl(row.album_cover),
    vinyl: vinylUrl(row.album_vinyl),
    hasLyrics: Boolean(row.has_lyrics),
    ...(row.entry_id !== undefined ? { entryId: row.entry_id } : {}),
  };
}

export function albumStatus(row) {
  if (row.status === 'draft') return 'draft';
  return row.visible ? 'published' : 'scheduled';
}

export function serializeAlbum(row) {
  return {
    id: row.id,
    title: row.title,
    type: row.type,
    description: row.description,
    cover: coverUrl(row.cover),
    vinyl: vinylUrl(row.vinyl),
    releaseDate: row.release_date,
    trackCount: row.track_count ?? 0,
    firstTrackId: row.first_track_id ?? null,
    duration: row.total_duration ?? 0,
    plays: row.total_plays ?? 0,
    status: albumStatus(row),
    publishAt: fromSqlDateTime(row.publish_at),
    announce: Boolean(row.announce),
  };
}

export function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

export function publicSettings() {
  const s = getSettings();
  return {
    name: s.artist_name,
    image: imageUrl(s.artist_image),
    accent: s.accent,
    vinyl: vinylUrl(s.vinyl_default),
    welcomeTitle: s.welcome_title || '',
    welcomeText: s.welcome_text || '',
  };
}

export function findVisibleTrack(id, user) {
  const row = db.prepare(`${TRACK_SELECT} WHERE t.id = ?`).get(id);
  if (!row) return null;
  if (!row.visible && user?.role !== 'admin') return null;
  return row;
}

export function playlistSummaries(userId) {
  const playlists = db.prepare(`
    SELECT p.id, p.name,
           (SELECT COUNT(*) FROM playlist_tracks pt
              JOIN tracks t ON t.id = pt.track_id
              JOIN albums a ON a.id = t.album_id
             WHERE pt.playlist_id = p.id AND ${VISIBLE}) AS track_count
    FROM playlists p
    WHERE p.user_id = ?
    ORDER BY p.created_at DESC, p.id DESC
  `).all(userId);

  const coversStmt = db.prepare(`
    SELECT a.cover FROM playlist_tracks pt
      JOIN tracks t ON t.id = pt.track_id
      JOIN albums a ON a.id = t.album_id
     WHERE pt.playlist_id = ? AND a.cover IS NOT NULL AND ${VISIBLE}
     GROUP BY a.id
     ORDER BY MIN(pt.position)
     LIMIT 4
  `);

  return playlists.map((p) => ({
    id: p.id,
    name: p.name,
    trackCount: p.track_count,
    covers: coversStmt.all(p.id).map((r) => coverUrl(r.cover)),
  }));
}
