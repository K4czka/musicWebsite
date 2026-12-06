// Dodaje przykładowe wydania z wygenerowaną muzyką (syntezator) i okładkami,
// żeby od razu było co przetestować.
//   npm run demo               — pełny zestaw demo (tylko na pustej bazie)
//   npm run demo -- --wiecej   — dogrywa dodatkowe albumy, EP i single do istniejącej bazy
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { db, transaction, AUDIO_DIR, COVER_DIR, VINYL_DIR } from '../server/db.js';
import { localDateString } from '../server/util.js';

const args = process.argv.slice(2);
const moreOnly = args.includes('--wiecej');
const { count } = db.prepare('SELECT COUNT(*) AS count FROM albums').get();
if (count > 0 && !moreOnly && !args.includes('--force')) {
  console.log('W bazie są już wydania — pomijam.');
  console.log('  npm run demo -- --wiecej   dogrywa dodatkowe albumy, EP i single');
  console.log('  npm run demo -- --force    dodaje cały zestaw demo jeszcze raz');
  process.exit(0);
}

// ---------- Prosty generator liczb losowych z ziarnem ----------
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- Synteza audio -> WAV ----------
const SR = 22050;
const midiFreq = (m) => 440 * 2 ** ((m - 69) / 12);

function synthTrack({ seed, bpm, root, bars = 16, minor = true }) {
  const rand = rng(seed);
  const beat = 60 / bpm;
  const barLen = beat * 4;
  const total = Math.ceil((bars * barLen + 1.5) * SR);
  const out = new Float32Array(total);

  const progressions = minor
    ? [[0, 3, 7], [8, 12, 15], [3, 7, 10], [10, 14, 17]]
    : [[0, 4, 7], [9, 12, 16], [5, 9, 12], [7, 11, 14]];
  const scale = minor ? [0, 3, 5, 7, 10, 12, 15, 17] : [0, 2, 4, 7, 9, 12, 14, 16];

  const add = (start, dur, fn) => {
    const s0 = Math.floor(start * SR);
    const n = Math.floor(dur * SR);
    for (let i = 0; i < n && s0 + i < total; i++) out[s0 + i] += fn(i / SR, i / n);
  };

  for (let bar = 0; bar < bars; bar++) {
    const chord = progressions[bar % progressions.length];
    const t0 = bar * barLen;
    const intro = bar < 2;
    const outro = bar >= bars - 1;

    // Pad (akord)
    for (const iv of chord) {
      const f = midiFreq(root + iv);
      add(t0, barLen, (t, p) => {
        const env = Math.min(1, p * 6) * Math.min(1, (1 - p) * 6);
        return 0.05 * env * (Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(2 * Math.PI * f * 2 * t));
      });
    }

    if (intro) continue;

    // Bas
    const bassF = midiFreq(root - 12 + chord[0]);
    for (let b = 0; b < 4; b++) {
      add(t0 + b * beat, beat * 0.9, (t, p) => {
        const env = Math.min(1, p * 40) * (1 - p) ** 1.5;
        const ph = (bassF * t) % 1;
        return 0.22 * env * (4 * Math.abs(ph - 0.5) - 1);
      });
    }

    // Perkusja
    for (let b = 0; b < 4; b++) {
      const tb = t0 + b * beat;
      if (b % 2 === 0) {
        add(tb, 0.25, (t, p) => 0.6 * (1 - p) ** 3 * Math.sin(2 * Math.PI * (50 + 90 * (1 - p) ** 4) * t * 2));
      } else {
        add(tb, 0.18, (_t, p) => 0.22 * (1 - p) ** 4 * (rand() * 2 - 1));
      }
      for (const off of [0, 0.5]) {
        add(tb + off * beat, 0.04, (_t, p) => 0.06 * (1 - p) ** 2 * (rand() * 2 - 1));
      }
    }

    if (outro) continue;

    // Melodia
    let idx = Math.floor(rand() * 4) + 2;
    for (let step = 0; step < 8; step++) {
      if (rand() < 0.22) continue;
      idx = Math.max(0, Math.min(scale.length - 1, idx + Math.floor(rand() * 5) - 2));
      const f = midiFreq(root + 12 + scale[idx]);
      const len = beat * (rand() < 0.25 ? 1 : 0.5);
      add(t0 + step * beat * 0.5, len, (t, p) => {
        const env = Math.min(1, p * 30) * (1 - p) ** 2;
        const vib = 1 + 0.004 * Math.sin(2 * Math.PI * 5 * t);
        const w = 2 * Math.PI * f * vib * t;
        return 0.13 * env * (Math.sin(w) + 0.4 * Math.sin(2 * w) + 0.15 * Math.sin(3 * w));
      });
    }
  }

  // Normalizacja i miękkie przesterowanie
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  const gain = peak > 0 ? 0.9 / peak : 1;
  const fade = Math.floor(1.5 * SR);
  const pcm = Buffer.alloc(total * 2);
  for (let i = 0; i < total; i++) {
    let v = Math.tanh(out[i] * gain * 1.2);
    if (i > total - fade) v *= (total - i) / fade;
    pcm.writeInt16LE(Math.round(v * 32767), i * 2);
  }

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SR, 24);
  header.writeUInt32LE(SR * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return { buffer: Buffer.concat([header, pcm]), duration: total / SR };
}

// ---------- Okładki PNG ----------
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

// Wzory okładek: circles (bańki), stripes (poziome pasy), sun (zachód słońca z pasami),
// rings (koncentryczne okręgi), grid (ukośna kratka).
function makeCover({ seed, from, to, accent, pattern = 'circles' }) {
  const size = 400;
  const rand = rng(seed);
  const circles = Array.from({ length: 5 }, () => ({
    x: rand() * size, y: rand() * size, r: 30 + rand() * 120, a: 0.12 + rand() * 0.25,
  }));
  const cx = size * (0.3 + rand() * 0.4);
  const cy = size * (0.3 + rand() * 0.4);
  const soft = (v) => Math.max(0, Math.min(1, v));
  const shape = (x, y) => {
    if (pattern === 'stripes') {
      const band = Math.floor(y / 26);
      return band % 3 === 0 && y > size * 0.35 ? 0.55 : 0;
    }
    if (pattern === 'sun') {
      const d = Math.hypot(x - size / 2, y - size * 0.62);
      if (d < size * 0.28 && y < size * 0.62) return Math.floor((size * 0.62 - y) / 14) % 2 === 0 || y < size * 0.45 ? 0.85 : 0;
      return 0;
    }
    if (pattern === 'rings') {
      const d = Math.hypot(x - cx, y - cy);
      return Math.floor(d / 18) % 2 === 0 ? soft(0.45 - d / (size * 1.6)) : 0;
    }
    if (pattern === 'grid') {
      return (Math.floor((x + y) / 34) % 2 === 0) !== (Math.floor((x - y + size) / 34) % 2 === 0) ? 0.22 : 0;
    }
    let k = 0;
    for (const c of circles) {
      const d = Math.hypot(x - c.x, y - c.y);
      if (d < c.r) k = Math.max(k, c.a * Math.min(1, (c.r - d) / 3));
    }
    return k;
  };
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const t = (x + y) / (2 * size);
      let rgb = from.map((c, i) => c + (to[i] - c) * t);
      const k = shape(x, y);
      if (k) rgb = rgb.map((v, i) => v + (accent[i] - v) * k);
      // delikatne ziarno jak na starym druku
      const grain = (rand() - 0.5) * 10;
      rgb = rgb.map((v) => Math.max(0, Math.min(255, v + grain)));
      const off = y * (size * 3 + 1) + 1 + x * 3;
      raw[off] = rgb[0];
      raw[off + 1] = rgb[1];
      raw[off + 2] = rgb[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Okrągła naklejka winyla (PNG z przezroczystym tłem): pierścienie w dwóch kolorach.
function makeLabel({ base, ring, dot }) {
  const size = 400;
  const c = size / 2;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - c, y + 0.5 - c) / c; // 0..1
      let rgb = base;
      if (d > 0.86 && d < 0.9) rgb = ring;
      else if (d > 0.62 && d < 0.66) rgb = ring;
      else if (d > 0.22 && d < 0.4) rgb = dot;
      const alpha = d <= 1 ? Math.round(255 * Math.min(1, (1 - d) * c)) : 0;
      const off = y * (size * 4 + 1) + 1 + x * 4;
      raw[off] = rgb[0];
      raw[off + 1] = rgb[1];
      raw[off + 2] = rgb[2];
      raw[off + 3] = alpha;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- Dane demo ----------
const LYRICS = {
  neony: `Miasto gaśnie, ale my nie
Neony piszą twoje imię na szkle
Idziemy pod prąd, pod wiatr, pod dach
Zostaw ten strach, zostaw ten strach

Świeć, świeć, zanim przyjdzie dzień
Świeć, świeć, ja zostanę tu jak cień`,
  tramwaj: `Ostatni tramwaj odjeżdża bez nas
Na przystanku zatrzymał się czas
Nie mam biletu, nie mam planu
Mam tylko ciebie i pół kilometra do rana`,
  swiatla: `Zapalam światła w pustym pokoju
Żeby nie zgubić drogi do domu
Każda żarówka to jedno wspomnienie
Każde wspomnienie to twoje imię`,
  przyplyw: `Woda wraca zawsze o tej samej porze
Ja wracam do ciebie, kiedy tylko mogę
Piasek pamięta każdy nasz krok
Przypływ zabierze nas jeszcze w tym roku`,
  sol: `Sól na skórze, wiatr we włosach
Lato kończy się powoli we wrześniu
Zostań jeszcze jeden dzień
Zanim morze zabierze nasz cień`,
  polnoc: `Wybija północ, miasto śpi
Tylko ja i radio, i ty
Jeszcze jedna piosenka, jeszcze jeden raz
Zanim ranek rozdzieli nas`,
  seans: `Ostatni seans pod gołym niebem
Projektor szumi, a ja już nie wiem
Czy patrzę na film, czy na ciebie
Napisy końcowe, a my wciąż w niebie`,
  deszcz: `Deszcz puka w okno od samego rana
Herbata stygnie, a ja wciąż w piżamie
Nie muszę dzisiaj nigdzie iść
Wtorek może poczekać, wtorek może zniknąć`,
  snieg: `Pierwszy śnieg na parapecie
Miasto nagle cichsze o połowę
Piszę twoje imię palcem na szybie
Zanim zniknie, zanim zdążę powiedzieć`,
  stacja: `Stacja benzynowa o trzeciej w nocy
Kawa z automatu i światło na oczy
Mapa na kolanach, w radiu szum
Jeszcze dwieście kilometrów i będę tu`,
};

const now = new Date();
const inDays = (d) => new Date(now.getTime() + d * 86400000);

const BASE = [
  {
    title: 'Nocne Miasto', type: 'album', release: '2025-10-17', status: 'published', publishAt: null,
    description: 'Debiutancki album — dziesięć nocy, jedno miasto.',
    cover: { from: [20, 24, 60], to: [120, 30, 90], accent: [255, 170, 80] },
    label: { base: [232, 162, 58], ring: [60, 28, 20], dot: [241, 230, 210] },
    tracks: [
      { title: 'Neony', bpm: 104, root: 57, lyrics: LYRICS.neony },
      { title: 'Ostatni tramwaj', bpm: 92, root: 55, lyrics: LYRICS.tramwaj },
      { title: 'Dachy', bpm: 112, root: 60, minor: false },
      { title: 'Świt nad rzeką', bpm: 84, root: 52, minor: false },
    ],
  },
  {
    title: 'Światła', type: 'single', release: '2026-06-05', status: 'published', publishAt: null,
    description: '',
    cover: { from: [250, 200, 90], to: [230, 80, 60], accent: [255, 255, 255] },
    tracks: [{ title: 'Światła', bpm: 98, root: 59, lyrics: LYRICS.swiatla }],
  },
  {
    title: 'Szkice', type: 'ep', release: null, status: 'draft', publishAt: null,
    description: 'Robocze wersje — niewidoczne dla słuchaczy.',
    cover: null,
    tracks: [
      { title: 'Szkic I', bpm: 120, root: 62 },
      { title: 'Szkic II', bpm: 76, root: 50, minor: false },
    ],
  },
  {
    title: 'Nowy rozdział', type: 'single', release: localDateString(inDays(7)), status: 'published',
    publishAt: inDays(7).toISOString().slice(0, 19).replace('T', ' '),
    description: 'Zaplanowana premiera.',
    cover: { from: [10, 70, 70], to: [10, 20, 30], accent: [120, 255, 210] },
    tracks: [{ title: 'Nowy rozdział', bpm: 100, root: 58 }],
  },
];

// Dodatkowy zestaw — więcej albumów, EP i singli, żeby dyskografia była pełniejsza.
// "Pierwszy śnieg" wychodzi 6 dni przed uruchomieniem skryptu, żeby w panelu admina było widać premierę.
const MORE = [
  {
    title: 'Pierwszy śnieg', type: 'ep', release: localDateString(inDays(-6)), status: 'published', publishAt: null,
    description: 'Trzy zimowe piosenki na pierwszy śnieg. Premiera EP-ki.',
    cover: { from: [230, 238, 245], to: [120, 150, 175], accent: [255, 255, 255], pattern: 'circles' },
    label: { base: [230, 238, 245], ring: [40, 70, 100], dot: [40, 70, 100] },
    tracks: [
      { title: 'Pierwszy śnieg', bpm: 92, root: 57, lyrics: LYRICS.snieg },
      { title: 'Parapet', bpm: 78, root: 52, minor: false },
      { title: 'Cisza w mieście', bpm: 104, root: 60 },
    ],
  },
  {
    title: 'Szum Fal', type: 'album', release: '2026-10-24', status: 'published', publishAt: null,
    description: 'Drugi album — nagrany nad morzem, w pustym domu po sezonie. Pięć utworów o wodzie, wietrze i powrotach.',
    cover: { from: [0, 26, 42], to: [13, 70, 90], accent: [232, 162, 58], pattern: 'sun' },
    label: { base: [0, 32, 48], ring: [232, 162, 58], dot: [230, 237, 241] },
    tracks: [
      { title: 'Przypływ', bpm: 96, root: 57, lyrics: LYRICS.przyplyw },
      { title: 'Latarnia', bpm: 84, root: 52, minor: false },
      { title: 'Sól na skórze', bpm: 108, root: 59, lyrics: LYRICS.sol },
      { title: 'Mewy', bpm: 118, root: 62, minor: false },
      { title: 'Odpływ', bpm: 72, root: 50 },
    ],
  },
  {
    title: 'Północ', type: 'single', release: '2026-09-19', status: 'published', publishAt: null,
    description: 'Singiel na długie jesienne noce. Nagrany w jedną noc, w jednym podejściu.',
    cover: { from: [0, 13, 21], to: [26, 49, 63], accent: [230, 237, 241], pattern: 'rings' },
    tracks: [{ title: 'Północ', bpm: 88, root: 55, bars: 16, lyrics: LYRICS.polnoc }],
  },
  {
    title: 'Neonowe Sny', type: 'ep', release: '2026-08-08', status: 'published', publishAt: null,
    description: 'Cztery nocne szkice z syntezatorem i automatem perkusyjnym.',
    cover: { from: [7, 32, 48], to: [60, 20, 70], accent: [255, 120, 180], pattern: 'stripes' },
    label: { base: [255, 120, 180], ring: [7, 32, 48], dot: [7, 32, 48] },
    tracks: [
      { title: 'Sen I', bpm: 110, root: 60 },
      { title: 'Neon Blue', bpm: 120, root: 57 },
      { title: 'Sen II', bpm: 90, root: 55, minor: false },
      { title: 'Do rana', bpm: 100, root: 53 },
    ],
  },
  {
    title: 'Taśma', type: 'single', release: '2026-02-14', status: 'published', publishAt: null,
    description: '',
    cover: { from: [60, 30, 20], to: [160, 80, 40], accent: [232, 162, 58], pattern: 'grid' },
    tracks: [{ title: 'Taśma', bpm: 102, root: 58, bars: 16 }],
  },
  {
    title: 'Ostatni seans', type: 'single', release: '2025-07-25', status: 'published', publishAt: null,
    description: 'Kino plenerowe, ostatni film lata i napisy końcowe, których nikt nie czyta.',
    cover: { from: [40, 20, 70], to: [220, 110, 60], accent: [250, 220, 140], pattern: 'sun' },
    tracks: [{ title: 'Ostatni seans', bpm: 94, root: 56, bars: 16, lyrics: LYRICS.seans }],
  },
  {
    title: 'Kaseta \'94', type: 'single', release: '2025-01-10', status: 'published', publishAt: null,
    description: '',
    cover: { from: [26, 49, 63], to: [101, 116, 123], accent: [0, 13, 21], pattern: 'stripes' },
    tracks: [{ title: 'Kaseta \'94', bpm: 106, root: 61, bars: 16, minor: false }],
  },
  {
    title: 'Zimowe Szkice', type: 'ep', release: '2024-12-13', status: 'published', publishAt: null,
    description: 'Trzy krótkie utwory nagrane przy oknie, kiedy padał śnieg.',
    cover: { from: [200, 215, 225], to: [76, 94, 103], accent: [255, 255, 255], pattern: 'circles' },
    tracks: [
      { title: 'Szron na szybie', bpm: 76, root: 52, minor: false },
      { title: 'Kakao', bpm: 92, root: 57, minor: false },
      { title: 'Biało', bpm: 68, root: 50 },
    ],
  },
  {
    title: 'Pocztówki z Północy', type: 'album', release: '2024-11-08', status: 'published', publishAt: null,
    description: 'Album z trasy. Każdy utwór to inne miasto i inna stacja benzynowa o trzeciej w nocy.',
    cover: { from: [0, 20, 32], to: [51, 71, 83], accent: [140, 200, 210], pattern: 'rings' },
    label: { base: [230, 237, 241], ring: [0, 20, 32], dot: [101, 116, 123] },
    tracks: [
      { title: 'Pierwsza pocztówka', bpm: 98, root: 57 },
      { title: 'Stacja', bpm: 104, root: 55, lyrics: LYRICS.stacja },
      { title: 'Szron', bpm: 80, root: 53, minor: false },
      { title: 'Długa droga', bpm: 112, root: 60 },
      { title: 'Powrót', bpm: 86, root: 52, minor: false },
    ],
  },
  {
    title: 'Deszczowy wtorek', type: 'single', release: '2024-05-17', status: 'published', publishAt: null,
    description: 'Piosenka o tym, że czasem dobrze jest po prostu zostać w domu.',
    cover: { from: [13, 38, 53], to: [76, 94, 103], accent: [180, 210, 225], pattern: 'circles' },
    tracks: [{ title: 'Deszczowy wtorek', bpm: 90, root: 54, bars: 16, lyrics: LYRICS.deszcz }],
  },
  {
    title: 'Echo', type: 'single', release: '2023-10-06', status: 'published', publishAt: null,
    description: '',
    cover: { from: [0, 0, 0], to: [26, 49, 63], accent: [232, 162, 58], pattern: 'rings' },
    tracks: [{ title: 'Echo', bpm: 100, root: 59, bars: 16 }],
  },
  {
    title: 'Analog', type: 'ep', release: '2023-06-09', status: 'published', publishAt: null,
    description: 'Debiutancka EP-ka. Wszystko nagrane na czterośladowym magnetofonie w piwnicy.',
    cover: { from: [70, 60, 45], to: [20, 30, 35], accent: [232, 162, 58], pattern: 'grid' },
    label: { base: [232, 162, 58], ring: [0, 13, 21], dot: [0, 13, 21] },
    tracks: [
      { title: 'Szum', bpm: 94, root: 55 },
      { title: 'Ścieżka B', bpm: 108, root: 58, minor: false },
      { title: 'Przewijanie', bpm: 120, root: 61 },
      { title: 'Koniec taśmy', bpm: 74, root: 50 },
    ],
  },
];

const existingTitles = new Set(db.prepare('SELECT title FROM albums').all().map((r) => r.title));
const releases = moreOnly ? MORE.filter((r) => !existingTitles.has(r.title)) : [...BASE, ...MORE];
if (!releases.length) {
  console.log('Wszystkie dodatkowe wydania demo już są w bazie.');
  process.exit(0);
}

let seed = moreOnly ? 101 : 1;
const publishedTracks = [];
for (const rel of releases) {
  let coverFile = null;
  if (rel.cover) {
    coverFile = `${crypto.randomUUID()}.png`;
    fs.writeFileSync(path.join(COVER_DIR, coverFile), makeCover({ seed: seed * 97, ...rel.cover }));
  }
  let vinylFile = null;
  if (rel.label) {
    vinylFile = `${crypto.randomUUID()}.png`;
    fs.writeFileSync(path.join(VINYL_DIR, vinylFile), makeLabel(rel.label));
  }
  const { lastInsertRowid: albumId } = db
    .prepare(`INSERT INTO albums (title, type, description, cover, vinyl, release_date, status, publish_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(rel.title, rel.type, rel.description, coverFile, vinylFile, rel.release, rel.status, rel.publishAt);

  rel.tracks.forEach((tr, i) => {
    const { buffer, duration } = synthTrack({ seed: seed++ * 1013, bpm: tr.bpm, root: tr.root, minor: tr.minor ?? true, bars: tr.bars ?? 12 });
    const file = `${crypto.randomUUID()}.wav`;
    fs.writeFileSync(path.join(AUDIO_DIR, file), buffer);
    const { lastInsertRowid } = db
      .prepare('INSERT INTO tracks (album_id, title, track_number, duration, file, lyrics) VALUES (?, ?, ?, ?, ?, ?)')
      .run(albumId, tr.title, i + 1, duration, file, tr.lyrics ?? '');
    if (rel.status === 'published' && !rel.publishAt) publishedTracks.push({ id: lastInsertRowid, release: rel.release });
  });
  console.log(`+ ${rel.type.toUpperCase().padEnd(6)} ${rel.title} (${rel.tracks.length} utw.)`);
}

// Przykładowa historia odtworzeń z ostatnich 30 dni (żeby statystyki nie były puste).
// Starsze wydania mają więcej odtworzeń "sprzed 30 dni", nic nie jest grane przed premierą.
const rand = rng(moreOnly ? 4242 : 42);
const insertPlay = db.prepare(`INSERT INTO plays (track_id, played_at) VALUES (?, datetime('now', ?, ?))`);
transaction(() => {
  publishedTracks.forEach(({ id, release }, idx) => {
    const popularity = moreOnly ? 0.15 + rand() * 0.75 : 1 / (idx + 1.5);
    const ageDays = release ? Math.max(0, Math.floor((now - new Date(`${release}T00:00:00`)) / 86400000)) : 30;
    let n = 0;
    for (let day = Math.min(29, ageDays); day >= 0; day--) {
      const perDay = Math.round(rand() * 14 * popularity + (day < 8 ? 3 : 0) * popularity * 2);
      for (let k = 0; k < perDay; k++) {
        // W dniu premiery bez cofania o minuty — żadne odtworzenie nie wypada przed wydaniem.
        const minutes = day === ageDays ? 0 : Math.floor(rand() * 600);
        insertPlay.run(id, `-${day} days`, `-${minutes} minutes`);
        n++;
      }
    }
    const older = ageDays > 30 ? Math.floor(rand() * 220 * popularity * (1 + ageDays / 365)) : 0;
    db.prepare('UPDATE tracks SET plays = ? WHERE id = ?').run(n + older, id);
  });
});

console.log('\nGotowe. Uruchom serwer: npm start');
