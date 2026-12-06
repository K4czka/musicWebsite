import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Ten sam plik .env co strona (klucz BOT_API_KEY musi się zgadzać po obu stronach).
try {
  process.loadEnvFile(path.join(ROOT, '.env'));
} catch {
  /* brak .env — sprawdzimy niżej, czego brakuje */
}

const require = createRequire(import.meta.url);

// FFmpeg: własna ścieżka z .env → binarka z pakietu ffmpeg-static → "ffmpeg" z PATH.
function findFfmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  try {
    const bundled = require('ffmpeg-static');
    if (bundled && fs.existsSync(bundled)) return bundled;
  } catch {
    /* pakiet niedostępny */
  }
  return 'ffmpeg';
}

export const config = {
  token: (process.env.DISCORD_TOKEN || '').trim(),
  // Serwer Discord, na którym komendy mają się pojawić od razu (bez tego rejestracja globalna, do ~1 h).
  guildId: (process.env.DISCORD_GUILD_ID || '').trim(),
  // 127.0.0.1 zamiast localhost: strona nasłuchuje tylko na IPv4.
  siteUrl: (process.env.SITE_URL || `http://127.0.0.1:${process.env.PORT || 3000}`).replace(/\/+$/, ''),
  botKey: (process.env.BOT_API_KEY || '').trim(),
  idleMs: Math.max(10, Number(process.env.BOT_IDLE_SECONDS) || 120) * 1000,
  // Serwery Discord, na których bot może działać (prywatny bot). DISCORD_GUILD_ID jest dozwolony automatycznie.
  allowedGuilds: new Set(
    [...(process.env.DISCORD_ALLOWED_GUILDS || '').split(/[\s,;]+/), process.env.DISCORD_GUILD_ID || '']
      .map((s) => s.trim())
      .filter((s) => /^\d{17,20}$/.test(s)),
  ),
  ffmpeg: findFfmpeg(),
};

// Uprawnienia w linku zapraszającym: wyświetlanie kanałów, wysyłanie wiadomości, osadzanie linków,
// łączenie z kanałem głosowym i mówienie.
export const INVITE_PERMISSIONS = 1024 + 2048 + 16384 + 1048576 + 2097152;
export const inviteUrl = (clientId) =>
  `https://discord.com/oauth2/authorize?client_id=${clientId}&scope=bot+applications.commands&permissions=${INVITE_PERMISSIONS}`;
