import './env.js';
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { ROOT, COVER_DIR, IMAGE_DIR, VINYL_DIR } from './db.js';
import { loadUser, sameOrigin, ensureAdmin, cleanupSessions, requireAccess, isBotRequest } from './auth.js';
import { publicSettings } from './queries.js';
import authRoutes from './routes/auth.js';
import publicRoutes from './routes/public.js';
import libraryRoutes from './routes/library.js';
import adminRoutes from './routes/admin.js';

const app = express();
const PUBLIC_DIR = path.join(ROOT, 'public');

app.disable('x-powered-by');
app.set('trust proxy', 'loopback');

app.use((_req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  res.set('X-Frame-Options', 'DENY');
  next();
});

app.use(express.json({ limit: '1mb' }));
app.use(loadUser);

// ---- API ----
app.use('/api', sameOrigin);
app.use('/api/auth', authRoutes);
// Strona prywatna: niezalogowany dostaje tylko nazwę i kolor (do ekranu logowania), nic więcej.
app.get('/api/site', (req, res, next) => {
  if (req.user || isBotRequest(req)) return next();
  const { name, accent } = publicSettings();
  res.json({ name, accent, private: true });
});
app.use('/api', requireAccess);
app.use('/api/me', libraryRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api', publicRoutes);
app.use('/api', (_req, res) => res.status(404).json({ error: 'Nie znaleziono' }));

// ---- Pliki ----
// Okładki i zdjęcia też tylko po zalogowaniu; "private", żeby żaden pośrednik ich nie zapamiętał.
const privateFiles = (dir) => express.static(dir, {
  index: false,
  cacheControl: false,
  setHeaders: (res) => res.set('Cache-Control', 'private, max-age=604800'),
});
app.use('/uploads', requireAccess);
app.use('/uploads/covers', privateFiles(COVER_DIR));
app.use('/uploads/images', privateFiles(IMAGE_DIR));
app.use('/uploads/vinyl', privateFiles(VINYL_DIR));
app.use(express.static(PUBLIC_DIR, { index: false }));

// Aplikacja jednostronicowa: każdy adres bez rozszerzenia dostaje index.html.
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  if (req.path.startsWith('/uploads/') || path.extname(req.path)) return next();
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.use((_req, res) => res.status(404).type('text').send('Nie znaleziono'));

// ---- Błędy ----
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  if (err instanceof multer.MulterError) {
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'Plik jest za duży (maks. 300 MB)' : 'Błąd przesyłania pliku';
    return res.status(400).json({ error: message });
  }
  if (err.expose && err.status) {
    const message = err.type === 'entity.parse.failed' ? 'Nieprawidłowe dane' : err.message;
    return res.status(err.status).json({ error: message });
  }
  console.error(err);
  res.status(500).json({ error: 'Wewnętrzny błąd serwera' });
});

const credentialsFile = ensureAdmin();
cleanupSessions();
setInterval(cleanupSessions, 6 * 60 * 60 * 1000).unref();

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
app.listen(PORT, HOST, () => {
  console.log(`\n  Strona działa:  http://localhost:${PORT}`);
  console.log(`  Panel admina:   http://localhost:${PORT}/admin`);
  if (credentialsFile) {
    console.log(`\n  Utworzono konto administratora. Login i hasło zapisano w pliku:\n  ${credentialsFile}`);
  }
  console.log('');
});
