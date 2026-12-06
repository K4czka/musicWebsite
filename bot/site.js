import { config } from './config.js';

// Klient API strony muzycznej. Strona jest prywatna, więc bot przedstawia się kluczem BOT_API_KEY.
// Widzi tylko opublikowane wydania (bez szkiców i przyszłych premier).

export const botHeaders = () => ({ 'x-bot-key': config.botKey });

/** Ten sam nagłówek w formacie opcji -headers FFmpeg (każda linia zakończona CRLF). */
export const ffmpegHeaders = () => `x-bot-key: ${config.botKey}` + String.fromCharCode(13, 10);

async function get(path) {
  let res;
  try {
    res = await fetch(`${config.siteUrl}/api${path}`, { headers: botHeaders() });
  } catch {
    throw new Error(`Strona nie odpowiada (${config.siteUrl}). Czy jest uruchomiona?`);
  }
  if (res.status === 401) {
    throw new Error('Strona nie wpuszcza bota — BOT_API_KEY w .env bota i strony musi być taki sam (po zmianie zrestartuj oba).');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error || `Błąd strony ${res.status}`);
  }
  return res.json();
}

// Prosta pamięć podręczna — lista wydań nie zmienia się co sekundę.
function cached(fn, ms) {
  let value = null;
  let until = 0;
  return async () => {
    if (value && Date.now() < until) return value;
    value = await fn();
    until = Date.now() + ms;
    return value;
  };
}

/** Utwór w kolejce bota: tylko to, czego potrzebujemy do grania i wyświetlania. */
export const toTrack = (t) => ({
  id: t.id,
  title: t.title,
  albumId: t.albumId,
  albumTitle: t.albumTitle,
  duration: t.duration,
});

export const site = {
  info: cached(() => get('/site'), 60_000),
  albums: cached(() => get('/albums'), 60_000),
  album: (id) => get(`/albums/${id}`),
  track: (id) => get(`/tracks/${id}`),
  search: (q) => get(`/search?q=${encodeURIComponent(q)}`),
  streamUrl: (id) => `${config.siteUrl}/api/tracks/${id}/stream`,

  /** Wszystkie publiczne utwory (do trybu radio), odświeżane co 5 minut. */
  allTracks: cached(async () => {
    const albums = await get('/albums');
    const lists = await Promise.all(albums.map((a) => get(`/albums/${a.id}`).then((d) => d.tracks).catch(() => [])));
    return lists.flat().map(toTrack);
  }, 5 * 60_000),

  /** Zgłoszenie odsłuchu — w statystykach strony liczy się jako "Discord", jeśli klucz się zgadza. */
  async reportPlay(trackId, guildId) {
    try {
      await fetch(`${config.siteUrl}/api/tracks/${trackId}/play`, {
        method: 'POST',
        headers: { ...botHeaders(), 'x-bot-guild': String(guildId) },
      });
    } catch {
      /* statystyka nie jest warta przerywania muzyki */
    }
  },
};
