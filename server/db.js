import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(__dirname, '..');
export const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
export const AUDIO_DIR = path.join(UPLOAD_DIR, 'audio');
export const COVER_DIR = path.join(UPLOAD_DIR, 'covers');
export const IMAGE_DIR = path.join(UPLOAD_DIR, 'images');
export const VINYL_DIR = path.join(UPLOAD_DIR, 'vinyl');

for (const dir of [DATA_DIR, AUDIO_DIR, COVER_DIR, IMAGE_DIR, VINYL_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

export const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS albums (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    title        TEXT NOT NULL,
    type         TEXT NOT NULL DEFAULT 'album' CHECK (type IN ('album', 'ep', 'single')),
    description  TEXT NOT NULL DEFAULT '',
    cover        TEXT,
    release_date TEXT,
    status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
    publish_at   TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS tracks (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    album_id     INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    title        TEXT NOT NULL,
    track_number INTEGER NOT NULL DEFAULT 0,
    duration     REAL NOT NULL DEFAULT 0,
    file         TEXT NOT NULL,
    lyrics       TEXT NOT NULL DEFAULT '',
    plays        INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_tracks_album ON tracks(album_id, track_number);

  CREATE TABLE IF NOT EXISTS plays (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    track_id  INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    user_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    played_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_plays_time ON plays(played_at);
  CREATE INDEX IF NOT EXISTS idx_plays_track ON plays(track_id, played_at);

  CREATE TABLE IF NOT EXISTS likes (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    track_id   INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, track_id)
  );

  CREATE TABLE IF NOT EXISTS playlists (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS playlist_tracks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    track_id    INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    position    INTEGER NOT NULL DEFAULT 0,
    added_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_playlist_tracks ON playlist_tracks(playlist_id, position);
`);

// Normalizacja tekstu do wyszukiwania: małe litery, bez polskich znaków diakrytycznych.
export function normalize(value) {
  return String(value ?? '')
    .toLocaleLowerCase('pl')
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}
db.function('norm', { deterministic: true }, (value) => normalize(value));

// ---- Migracje ----
// v2: naklejka winyla przy wydaniu (PNG od admina).
const albumColumns = db.prepare('PRAGMA table_info(albums)').all().map((c) => c.name);
if (!albumColumns.includes('vinyl')) db.exec('ALTER TABLE albums ADD COLUMN vinyl TEXT');
// v5: zapowiedź zaplanowanej premiery na stronie głównej (okładka, tytuł, odliczanie — bez utworów).
if (!albumColumns.includes('announce')) db.exec('ALTER TABLE albums ADD COLUMN announce INTEGER NOT NULL DEFAULT 0');
// v3: źródło odtworzenia — strona ('web') albo bot Discord ('discord').
const playColumns = db.prepare('PRAGMA table_info(plays)').all().map((c) => c.name);
if (!playColumns.includes('source')) db.exec(`ALTER TABLE plays ADD COLUMN source TEXT NOT NULL DEFAULT 'web'`);

// v4: strona prywatna — blokowanie kont, ostatnia wizyta, zaproszenia, reset hasła, historia logowań.
const userColumns = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
if (!userColumns.includes('blocked_at')) db.exec('ALTER TABLE users ADD COLUMN blocked_at TEXT');
if (!userColumns.includes('last_seen_at')) db.exec('ALTER TABLE users ADD COLUMN last_seen_at TEXT');
db.exec(`
  CREATE TABLE IF NOT EXISTS invites (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT NOT NULL UNIQUE,
    note       TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    used_at    TEXT,
    used_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    revoked_at TEXT
  );
  CREATE TABLE IF NOT EXISTS password_resets (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT NOT NULL UNIQUE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    used_at    TEXT
  );
  CREATE TABLE IF NOT EXISTS logins (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    username   TEXT NOT NULL DEFAULT '',
    event      TEXT NOT NULL,
    ip         TEXT,
    user_agent TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_logins_time ON logins(created_at);
`);

const DEFAULT_SETTINGS = {
  artist_name: 'Nazwa Artysty',
  artist_image: '',
  accent: '#ffffff',
  vinyl_default: '',
  welcome_title: '',
  welcome_text: 'Usiądź wygodnie, połóż igłę i posłuchaj.',
};
const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) insertSetting.run(key, value);

// v2: nowy motyw retro — stary domyślny fioletowy akcent zamieniamy na bursztyn (tylko raz).
const theme = db.prepare(`SELECT value FROM settings WHERE key = 'theme_version'`).get();
if (!theme) {
  db.prepare(`UPDATE settings SET value = '#e8a23a' WHERE key = 'accent' AND value = '#9b7bff'`).run();
  db.prepare(`INSERT INTO settings (key, value) VALUES ('theme_version', '2')`).run();
}

export function transaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
