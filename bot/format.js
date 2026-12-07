// Formatowanie tekstów w wiadomościach bota.

// Każda wiadomość bota zaczyna się od nutki. To zwykły znak, nie emotka — emotki są tylko przy głośności.
export const NOTE = '♫';
export const say = (text) => `${NOTE} ┃ ${text}`;

export function fmtTime(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export function progressBar(position, duration, width = 16) {
  const p = duration ? Math.min(1, position / duration) : 0;
  const at = Math.min(width - 1, Math.round(p * (width - 1)));
  return `${'▬'.repeat(at)}●${'▬'.repeat(width - 1 - at)}`;
}

export const normalize = (value) => String(value ?? '')
  .toLocaleLowerCase('pl')
  .replace(/ł/g, 'l')
  .normalize('NFD')
  .replace(/[̀-ͯ]/g, '');

export const TYPE_LABEL = { album: 'Album', ep: 'EP', single: 'Singiel' };

export const truncate = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export function plural(n, one, few, many) {
  if (n === 1) return one;
  const n10 = n % 10;
  const n100 = n % 100;
  return n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14) ? few : many;
}

export const tracksLabel = (n) => `${n} ${plural(n, 'utwór', 'utwory', 'utworów')}`;
