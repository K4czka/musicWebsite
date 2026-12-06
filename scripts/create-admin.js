// Tworzy konto admina albo ustawia nowe hasło istniejącemu kontu.
// Użycie: npm run create-admin -- <login> <hasło>
import { db } from '../server/db.js';
import { hashPassword } from '../server/auth.js';

const [username, password] = process.argv.slice(2);
if (!username || !password) {
  console.log('Użycie: npm run create-admin -- <login> <hasło>');
  process.exit(1);
}
if (password.length < 8) {
  console.log('Hasło musi mieć co najmniej 8 znaków.');
  process.exit(1);
}

const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
if (existing) {
  db.prepare(`UPDATE users SET role = 'admin', password_hash = ? WHERE id = ?`).run(hashPassword(password), existing.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id);
  console.log(`Zaktualizowano konto „${username}” (rola: admin, nowe hasło).`);
} else {
  db.prepare(`INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'admin')`).run(username, hashPassword(password));
  console.log(`Utworzono konto admina „${username}”.`);
}
