import { Router } from 'express';
import { db, transaction } from '../db.js';
import {
  createSession, destroySession, hashPassword, verifyPassword, requireUser, loginRateLimit, sha256, logEvent,
} from '../auth.js';
import { playlistSummaries } from '../queries.js';
import { HttpError } from '../util.js';

// Strona jest prywatna: nie ma otwartej rejestracji. Konto powstaje tylko
// z linku-zaproszenia albo ręcznie w panelu admina.
const router = Router();

export function mePayload(user) {
  if (!user) return { user: null, likedIds: [], playlists: [] };
  const likedIds = db.prepare('SELECT track_id FROM likes WHERE user_id = ?').all(user.id).map((r) => r.track_id);
  return {
    user: { id: user.id, username: user.username, role: user.role },
    likedIds,
    playlists: playlistSummaries(user.id),
  };
}

export function validateUsername(value) {
  const username = String(value ?? '').trim();
  if (!/^[\p{L}\p{N}_.-]{3,30}$/u.test(username)) {
    throw new HttpError(400, 'Nazwa użytkownika: 3–30 znaków (litery, cyfry, _ . -)');
  }
  return username;
}

export function validatePassword(value) {
  const password = String(value ?? '');
  if (password.length < 8) throw new HttpError(400, 'Hasło musi mieć co najmniej 8 znaków');
  if (password.length > 200) throw new HttpError(400, 'Hasło jest za długie');
  return password;
}

// Ważny token jednorazowy (zaproszenie albo reset hasła).
const findInvite = db.prepare(`
  SELECT * FROM invites
  WHERE token_hash = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > datetime('now')
`);
const findReset = db.prepare(`
  SELECT r.*, u.username FROM password_resets r JOIN users u ON u.id = r.user_id
  WHERE r.token_hash = ? AND r.used_at IS NULL AND r.expires_at > datetime('now')
`);

router.get('/me', (req, res) => {
  res.json(mePayload(req.user));
});

router.post('/login', loginRateLimit, (req, res) => {
  const username = String(req.body?.username ?? '').trim();
  const password = String(req.body?.password ?? '');
  const user = db.prepare('SELECT id, username, role, password_hash, blocked_at FROM users WHERE username = ?').get(username);
  if (!user || !verifyPassword(password, user.password_hash)) {
    logEvent(req, { userId: user?.id ?? null, username, event: 'failed' });
    throw new HttpError(401, 'Nieprawidłowy login lub hasło');
  }
  if (user.blocked_at) {
    logEvent(req, { userId: user.id, username: user.username, event: 'blocked' });
    throw new HttpError(403, 'To konto jest zablokowane.');
  }
  createSession(res, user.id);
  logEvent(req, { userId: user.id, username: user.username, event: 'login' });
  res.json(mePayload(user));
});

router.post('/logout', (req, res) => {
  destroySession(req, res);
  res.json({ ok: true });
});

router.post('/password', requireUser, (req, res) => {
  const current = String(req.body?.current ?? '');
  const next = validatePassword(req.body?.next);
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!verifyPassword(current, row.password_hash)) throw new HttpError(400, 'Obecne hasło jest nieprawidłowe');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(next), req.user.id);
  res.json({ ok: true });
});

// ---- Zaproszenia ----

router.get('/invite/:token', loginRateLimit, (req, res) => {
  res.json({ valid: Boolean(findInvite.get(sha256(req.params.token))) });
});

router.post('/register', loginRateLimit, (req, res) => {
  const invite = findInvite.get(sha256(String(req.body?.invite ?? '')));
  if (!invite) throw new HttpError(403, 'Zaproszenie jest nieważne, wykorzystane albo wygasło. Poproś o nowe.');
  const username = validateUsername(req.body?.username);
  const password = validatePassword(req.body?.password);
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
    throw new HttpError(409, 'Ta nazwa użytkownika jest już zajęta');
  }
  const passwordHash = hashPassword(password);
  // Konto i zużycie zaproszenia razem albo wcale; warunek w UPDATE chroni przed dwiema równoczesnymi rejestracjami.
  const lastInsertRowid = transaction(() => {
    const { lastInsertRowid: id } = db.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)').run(username, passwordHash);
    const used = db
      .prepare(`UPDATE invites SET used_at = datetime('now'), used_by = ? WHERE id = ? AND used_at IS NULL`)
      .run(id, invite.id);
    if (!used.changes) throw new HttpError(403, 'To zaproszenie zostało właśnie wykorzystane.');
    return id;
  });
  createSession(res, lastInsertRowid);
  logEvent(req, { userId: lastInsertRowid, username, event: 'invite' });
  const user = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(lastInsertRowid);
  res.status(201).json(mePayload(user));
});

// ---- Reset hasła (link wygenerowany przez admina) ----

router.get('/reset/:token', loginRateLimit, (req, res) => {
  const reset = findReset.get(sha256(req.params.token));
  res.json(reset ? { valid: true, username: reset.username } : { valid: false });
});

router.post('/reset', loginRateLimit, (req, res) => {
  const reset = findReset.get(sha256(String(req.body?.token ?? '')));
  if (!reset) throw new HttpError(403, 'Link do zmiany hasła jest nieważny albo wygasł. Poproś o nowy.');
  const password = validatePassword(req.body?.password);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), reset.user_id);
  db.prepare(`UPDATE password_resets SET used_at = datetime('now') WHERE id = ?`).run(reset.id);
  // Nowe hasło wylogowuje wszystkie inne urządzenia.
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(reset.user_id);
  const user = db.prepare('SELECT id, username, role, blocked_at FROM users WHERE id = ?').get(reset.user_id);
  if (user.blocked_at) throw new HttpError(403, 'To konto jest zablokowane.');
  createSession(res, user.id);
  logEvent(req, { userId: user.id, username: user.username, event: 'reset' });
  res.json(mePayload(user));
});

export default router;
