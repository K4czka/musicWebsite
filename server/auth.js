import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, DATA_DIR } from './db.js';
import { HttpError } from './util.js';

const COOKIE_NAME = 'sid';
const SESSION_DAYS = 30;

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  const [alg, saltHex, hashHex] = String(stored).split('$');
  if (alg !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

export const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
export const newToken = () => crypto.randomBytes(32).toString('base64url');

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

export function createSession(res, userId) {
  const token = newToken();
  db.prepare(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', ?))`)
    .run(sha256(token), userId, `+${SESSION_DAYS} days`);
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

export function destroySession(req, res) {
  const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  res.clearCookie(COOKIE_NAME, { path: '/' });
}

// Zablokowane konto nie ma ważnych sesji, nawet gdyby jakaś została w bazie.
const findSession = db.prepare(`
  SELECT u.id, u.username, u.role
  FROM sessions s JOIN users u ON u.id = s.user_id
  WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND u.blocked_at IS NULL
`);

// Ostatnia wizyta zapisywana najwyżej raz na 5 minut na osobę.
const lastSeenWritten = new Map();
const touchUser = db.prepare(`UPDATE users SET last_seen_at = datetime('now') WHERE id = ?`);

export function loadUser(req, _res, next) {
  const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
  req.user = token ? findSession.get(sha256(token)) ?? null : null;
  if (req.user) {
    const now = Date.now();
    if ((lastSeenWritten.get(req.user.id) ?? 0) < now - 5 * 60 * 1000) {
      lastSeenWritten.set(req.user.id, now);
      touchUser.run(req.user.id);
    }
  }
  next();
}

// Bot Discord podpisuje żądania kluczem BOT_API_KEY (ten sam w pliku .env strony i bota).
export function isBotRequest(req) {
  const expected = process.env.BOT_API_KEY;
  const given = req.get('x-bot-key');
  if (!expected || !given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Strona prywatna: dalej tylko zalogowani albo bot z kluczem. */
export function requireAccess(req, res, next) {
  if (req.user || isBotRequest(req)) return next();
  res.status(401).json({ error: 'Zaloguj się, żeby korzystać ze strony.' });
}

/** Zapis do historii logowań (udane, nieudane, zablokowane, zaproszenia, reset hasła). */
export function logEvent(req, { userId = null, username = '', event }) {
  db.prepare('INSERT INTO logins (user_id, username, event, ip, user_agent) VALUES (?, ?, ?, ?, ?)')
    .run(userId, String(username).slice(0, 60), event, req.ip ?? null, String(req.get('user-agent') || '').slice(0, 300));
}

export function requireUser(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'Musisz być zalogowany'));
  next();
}

export function requireAdmin(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'Musisz być zalogowany'));
  if (req.user.role !== 'admin') return next(new HttpError(403, 'Brak uprawnień'));
  next();
}

// Ochrona przed CSRF: zmiany stanu tylko z tej samej domeny.
export function sameOrigin(req, _res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const origin = req.get('origin');
  if (origin) {
    let host;
    try {
      host = new URL(origin).host;
    } catch {
      host = null;
    }
    if (host !== req.get('host')) return next(new HttpError(403, 'Niedozwolone źródło żądania'));
  }
  next();
}

// Proste ograniczenie liczby prób logowania (w pamięci).
const attempts = new Map();
export function loginRateLimit(req, _res, next) {
  const key = req.ip;
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || entry.reset < now) {
    attempts.set(key, { count: 1, reset: now + 10 * 60 * 1000 });
    return next();
  }
  entry.count += 1;
  if (entry.count > 20) return next(new HttpError(429, 'Zbyt wiele prób. Spróbuj ponownie za kilka minut.'));
  next();
}

export function cleanupSessions() {
  db.prepare(`DELETE FROM sessions WHERE expires_at <= datetime('now')`).run();
}

// Przy pierwszym uruchomieniu tworzy konto admina i zapisuje hasło do pliku w folderze data/.
export function ensureAdmin() {
  const admin = db.prepare(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`).get();
  if (admin) return null;
  const username = 'admin';
  const password = crypto.randomBytes(9).toString('base64url');
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (existing) {
    db.prepare(`UPDATE users SET role = 'admin', password_hash = ? WHERE id = ?`).run(hashPassword(password), existing.id);
  } else {
    db.prepare(`INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'admin')`).run(username, hashPassword(password));
  }
  const file = path.join(DATA_DIR, 'admin-credentials.txt');
  fs.writeFileSync(
    file,
    `Dane logowania administratora (utworzone ${new Date().toLocaleString('pl-PL')})\n` +
      `Login: ${username}\nHasło: ${password}\n\n` +
      `Zmień hasło w Panelu admina -> Ustawienia, a potem usuń ten plik.\n`,
  );
  return file;
}
