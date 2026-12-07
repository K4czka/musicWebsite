import { api } from './api.js';
import { player } from './player.js';
import { on as onStore } from './store.js';
import { icon } from './icons.js';
import { esc, fmtTime, coverHTML, makeSlider, emptyState, openModal } from './ui.js';
import { likeButtonHTML, vinylHTML, labelFor } from './components.js';
import { addToPlaylistDialog } from './actions.js';

// Odtwarzacz: mała kapsuła na dole + pełnoekranowy widok "Teraz gra" z gramofonem.

let expanded = false;
let tab = 'lyrics'; // 'lyrics' | 'queue'
const lyricsCache = new Map();

const capsule = () => document.getElementById('capsule');
const np = () => document.getElementById('nowplaying');

// ---------- Teksty ----------

// Przy okazji tekstu bierzemy świeże dane wydania: okładka i naklejka winyla mogły się zmienić,
// a kolejka w odtwarzaczu bywa zapamiętana jeszcze z poprzedniej wizyty.
async function getLyrics(track) {
  if (!lyricsCache.has(track.id)) {
    try {
      const data = await api(`/tracks/${track.id}`);
      lyricsCache.set(track.id, data.lyrics || '');
      player.patchAlbum(data.albumId, { cover: data.cover, vinyl: data.vinyl, albumTitle: data.albumTitle });
    } catch {
      lyricsCache.set(track.id, '');
    }
  }
  return lyricsCache.get(track.id);
}

export function clearLyricsCache(trackId) {
  if (trackId) lyricsCache.delete(trackId);
  else lyricsCache.clear();
}

/** Pokaż tekst: dla granego utworu otwiera pełny ekran, dla innego — okienko. */
export async function openLyrics(track) {
  if (player.current?.id === track.id) {
    tab = 'lyrics';
    expand();
    return;
  }
  const modal = openModal({ title: track.title, body: '<div class="loading small"><div class="spinner"></div></div>' });
  const lyrics = await getLyrics(track);
  modal.body.innerHTML = lyrics
    ? `<div class="lyrics lyrics-modal">${esc(lyrics)}</div>`
    : emptyState({ iconName: 'mic', title: 'Brak tekstu', text: 'Ten utwór nie ma jeszcze dodanego tekstu.' });
}

// ---------- Pełny ekran ----------

export function expand() {
  if (!player.current) return;
  expanded = true;
  np().hidden = false;
  document.body.classList.add('np-open');
  np().classList.add('show');
  renderTrack();
  renderTab();
  np().querySelector('[data-collapse]').focus();
}

export function collapse() {
  if (!expanded) return;
  expanded = false;
  np().classList.remove('show');
  document.body.classList.remove('np-open');
  setTimeout(() => {
    if (!expanded) np().hidden = true;
  }, 260);
}

function queueItem(t, attrs, { current = false, removable = false } = {}) {
  return `<div class="q-item ${current ? 'is-current' : ''}" ${attrs}>
    ${coverHTML(t.cover, { seed: t.albumId, cls: 'cover-sm' })}
    <div class="q-text">
      <div class="q-title">${esc(t.title)}</div>
      <div class="q-sub">${esc(t.albumTitle || '')}</div>
    </div>
    <span class="q-time">${fmtTime(t.duration)}</span>
    ${removable ? `<button class="icon-btn" data-remove aria-label="Usuń z kolejki">${icon('close', 16)}</button>` : ''}
  </div>`;
}

async function renderTab() {
  if (!expanded) return;
  const root = np();
  root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  const body = root.querySelector('.np-tabbody');
  const track = player.current;
  if (!track) return;

  if (tab === 'queue') {
    const upcoming = player.upcoming();
    body.innerHTML = `
      ${player.manual.length ? `
        <h4 class="q-head">Następne w kolejce</h4>
        ${player.manual.map((t, i) => queueItem(t, `data-manual="${i}"`, { removable: true })).join('')}` : ''}
      ${upcoming.length ? `
        <h4 class="q-head">Dalej z: ${esc(player.context.name || 'listy')}</h4>
        ${upcoming.map((t, i) => queueItem(t, `data-upcoming="${i + 1}"`)).join('')}` : ''}
      ${!player.manual.length && !upcoming.length ? '<p class="muted small q-empty">Po tym utworze kolejka się kończy.</p>' : ''}`;
    return;
  }

  if (!lyricsCache.has(track.id)) body.innerHTML = '<div class="loading small"><div class="spinner"></div></div>';
  const lyrics = await getLyrics(track);
  if (tab !== 'lyrics' || player.current?.id !== track.id) return;
  body.innerHTML = lyrics
    ? `<div class="lyrics">${esc(lyrics)}</div>`
    : `<p class="muted q-empty">Ten utwór nie ma jeszcze tekstu.</p>`;
}

function renderTrack() {
  const t = player.current;
  const root = np();
  if (!t) return;
  root.style.setProperty('--np-cover', t.cover ? `url("${t.cover}")` : 'none');
  root.querySelector('.tt-platter').innerHTML = vinylHTML(labelFor(t), { spin: 'playing', cls: 'is-active np-vinyl' });
  root.querySelector('.np-meta').innerHTML = `
    <a href="/album/${t.albumId}" class="np-cover" data-collapse-link>${coverHTML(t.cover, { seed: t.albumId, cls: 'cover-md' })}</a>
    <div class="np-text">
      <h2 class="np-title">${esc(t.title)}</h2>
      <a href="/album/${t.albumId}" class="np-album" data-collapse-link>${esc(t.albumTitle || '')}</a>
    </div>
    ${likeButtonHTML(t.id, 22)}`;
  root.querySelector('.np-context').textContent = player.context.name || '';
}

// ---------- Inicjalizacja ----------

export function initNowPlaying() {
  const cap = capsule();
  cap.innerHTML = `
    <div class="cap-inner">
      <div class="cap-extra" aria-hidden="true">
        <div class="cap-extra-inner">
          <div class="cap-lyrics">
            <p class="cap-line cap-line-cur"></p>
            <p class="cap-line cap-line-next"></p>
          </div>
          <div class="cap-bar">
            <span class="cap-time cap-cur">0:00</span>
            <div class="cap-seek" aria-label="Postęp utworu"></div>
            <span class="cap-time cap-dur">0:00</span>
            <button class="icon-btn cap-mute" aria-label="Wycisz">${icon('volume', 16)}</button>
            <div class="cap-vol" aria-label="Głośność"></div>
          </div>
        </div>
      </div>
      <div class="cap-row">
      <button class="cap-disc" data-expand aria-label="Otwórz odtwarzacz"></button>
      <button class="cap-meta" data-expand aria-label="Otwórz odtwarzacz">
        <span class="cap-title"></span>
        <span class="cap-sub"></span>
      </button>
      <span class="cap-like"></span>
      <div class="cap-controls">
        <button class="icon-btn cap-prev" aria-label="Poprzedni">${icon('prev', 18)}</button>
        <button class="cap-play" aria-label="Odtwórz"><span class="cap-play-icon">${icon('play', 18)}</span></button>
        <button class="icon-btn cap-next" aria-label="Następny">${icon('next', 18)}</button>
      </div>
      <button class="icon-btn cap-expand" data-expand aria-label="Rozwiń odtwarzacz">${icon('chevronUp', 20)}</button>
      </div>
    </div>`;

  const root = np();
  root.innerHTML = `
    <div class="np-bg"></div>
    <div class="np-inner">
      <header class="np-head">
        <button class="icon-btn icon-btn-lg" data-collapse aria-label="Zwiń odtwarzacz">${icon('chevronDown', 26)}</button>
        <div class="np-from"><span class="eyebrow">Teraz gra</span><span class="np-context"></span></div>
        <button class="icon-btn icon-btn-lg" data-np-add aria-label="Dodaj do playlisty">${icon('listPlus', 22)}</button>
      </header>
      <div class="np-body">
        <div class="np-deck">
          <div class="turntable">
            <div class="tt-platter"></div>
            <svg class="tt-arm" viewBox="0 0 100 100" aria-hidden="true">
              <g class="tt-arm-swing">
                <rect x="85.5" y="3" width="5" height="7" rx="1.2" class="tt-weight"/>
                <path d="M88 13 L84.5 57 L68 69" class="tt-tube"/>
                <path d="M66.2 66.4 L71.3 72.1 L67.4 75.4 L62.3 69.7 Z" class="tt-head"/>
              </g>
              <circle cx="88" cy="13" r="5.2" class="tt-pivot"/>
              <circle cx="88" cy="13" r="2" class="tt-pivot-cap"/>
            </svg>
            <span class="tt-led" title="33⅓"></span>
          </div>
        </div>
        <div class="np-side">
          <div class="np-meta"></div>
          <div class="np-progress">
            <div class="np-seek" aria-label="Postęp utworu"></div>
            <div class="np-times"><span class="np-cur">0:00</span><span class="np-dur">0:00</span></div>
          </div>
          <div class="np-controls">
            <button class="icon-btn np-shuffle" aria-label="Losowo">${icon('shuffle', 20)}</button>
            <button class="icon-btn icon-btn-lg np-prev" aria-label="Poprzedni">${icon('prev', 26)}</button>
            <button class="np-play" aria-label="Odtwórz">${icon('play', 28)}</button>
            <button class="icon-btn icon-btn-lg np-next" aria-label="Następny">${icon('next', 26)}</button>
            <button class="icon-btn np-repeat" aria-label="Powtarzanie">${icon('repeat', 20)}</button>
          </div>
          <div class="np-volume">
            <button class="icon-btn np-mute" aria-label="Wycisz">${icon('volume', 18)}</button>
            <div class="np-vol"></div>
          </div>
          <div class="np-tabs" role="tablist">
            <button class="np-tab" data-tab="lyrics" role="tab">Tekst</button>
            <button class="np-tab" data-tab="queue" role="tab">Kolejka</button>
          </div>
          <div class="np-tabbody"></div>
        </div>
      </div>
    </div>`;

  const $c = (s) => cap.querySelector(s);
  const $n = (s) => root.querySelector(s);

  const seek = makeSlider($n('.np-seek'), {
    onInput: (v) => {
      $n('.np-cur').textContent = fmtTime(v * player.duration);
    },
    onCommit: (v) => player.seek(v * player.duration),
  });
  const volume = makeSlider($n('.np-vol'), { onInput: (v) => player.setVolume(v) });
  const capSeek = makeSlider($c('.cap-seek'), {
    onInput: (v) => {
      $c('.cap-cur').textContent = fmtTime(v * player.duration);
    },
    onCommit: (v) => player.seek(v * player.duration),
  });
  const capVolume = makeSlider($c('.cap-vol'), { onInput: (v) => player.setVolume(v) });

  // Tekst nad paskiem: bez znaczników czasu linijka jest przybliżana z postępu utworu
  // (zakładamy, że śpiew zajmuje mniej więcej środkowe 88% nagrania).
  let capLines = [];
  let capLineIndex = -1;
  let capLinesFor = null;

  async function loadCapLyrics(track) {
    capLinesFor = track?.id ?? null;
    capLines = [];
    capLineIndex = -1;
    cap.classList.add('no-lyrics');
    if (!track) return;
    const lyrics = await getLyrics(track);
    if (capLinesFor !== track.id) return;
    capLines = lyrics.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    cap.classList.toggle('no-lyrics', !capLines.length);
    renderCapLyrics(true);
  }

  function renderCapLyrics(force = false) {
    if (!capLines.length) return;
    const d = player.duration;
    const p = d ? player.currentTime / d : 0;
    const idx = Math.min(capLines.length - 1, Math.max(0, Math.floor(((p - 0.06) / 0.88) * capLines.length)));
    if (idx === capLineIndex && !force) return;
    capLineIndex = idx;
    const cur = $c('.cap-line-cur');
    const next = $c('.cap-line-next');
    cur.textContent = capLines[idx];
    next.textContent = capLines[idx + 1] ?? '';
    const lyricsEl = $c('.cap-lyrics');
    lyricsEl.classList.remove('swap');
    void lyricsEl.offsetWidth; // restart animacji
    lyricsEl.classList.add('swap');
  }

  function renderCapsuleTrack() {
    const t = player.current;
    cap.hidden = !t;
    document.body.classList.toggle('has-player', Boolean(t));
    if (!t) {
      collapse();
      return;
    }
    $c('.cap-disc').innerHTML = vinylHTML(labelFor(t), { spin: 'playing', cls: 'is-active' });
    $c('.cap-title').textContent = t.title;
    $c('.cap-sub').textContent = t.albumTitle || '';
    $c('.cap-like').innerHTML = likeButtonHTML(t.id, 18);
    if (capLinesFor !== t.id) loadCapLyrics(t);
  }

  function renderState() {
    const playing = player.playing;
    $c('.cap-play-icon').innerHTML = icon(playing ? 'pause' : 'play', 18);
    $c('.cap-play').setAttribute('aria-label', playing ? 'Wstrzymaj' : 'Odtwórz');
    $n('.np-play').innerHTML = icon(playing ? 'pause' : 'play', 28);
    $n('.np-play').setAttribute('aria-label', playing ? 'Wstrzymaj' : 'Odtwórz');
    $n('.np-shuffle').classList.toggle('on', player.shuffle);
    const rep = $n('.np-repeat');
    rep.classList.toggle('on', player.repeat !== 'off');
    rep.innerHTML = icon(player.repeat === 'one' ? 'repeatOne' : 'repeat', 20);
    rep.setAttribute('aria-label', { off: 'Powtarzanie: wyłączone', all: 'Powtarzanie: wszystkie', one: 'Powtarzanie: jeden utwór' }[player.repeat]);
    const vol = player.muted ? 0 : player.volume;
    $n('.np-mute').innerHTML = icon(vol === 0 ? 'mute' : vol < 0.5 ? 'volumeLow' : 'volume', 18);
    $c('.cap-mute').innerHTML = icon(vol === 0 ? 'mute' : vol < 0.5 ? 'volumeLow' : 'volume', 16);
    volume.set(vol);
    capVolume.set(vol);
    document.body.classList.toggle('is-playing', playing);
    const artist = document.body.dataset.artist || 'Muzyka';
    document.title = player.current && playing ? `${player.current.title} · ${artist}` : artist;
  }

  function renderTime() {
    const d = player.duration;
    const t = player.currentTime;
    const p = d ? t / d : 0;
    $c('.cap-play').style.setProperty('--p', `${p * 100}%`);
    if (!seek.dragging) {
      $n('.np-cur').textContent = fmtTime(t);
      seek.set(p);
    }
    if (!capSeek.dragging) {
      $c('.cap-cur').textContent = fmtTime(t);
      capSeek.set(p);
    }
    $n('.np-dur').textContent = fmtTime(d);
    $c('.cap-dur').textContent = fmtTime(d);
    renderCapLyrics();
  }

  // Kapsuła
  cap.addEventListener('click', (e) => {
    if (e.target.closest('[data-expand]')) expand();
  });
  $c('.cap-play').onclick = () => player.toggle();
  $c('.cap-prev').onclick = () => player.prev();
  $c('.cap-next').onclick = () => player.next();
  $c('.cap-mute').onclick = () => player.toggleMute();

  // Pełny ekran
  $n('.np-play').onclick = () => player.toggle();
  $n('.np-prev').onclick = () => player.prev();
  $n('.np-next').onclick = () => player.next();
  $n('.np-shuffle').onclick = () => player.toggleShuffle();
  $n('.np-repeat').onclick = () => player.cycleRepeat();
  $n('.np-mute').onclick = () => player.toggleMute();
  $n('[data-np-add]').onclick = () => player.current && addToPlaylistDialog(player.current);
  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-collapse]') || e.target.closest('[data-collapse-link]')) return collapse();
    const tabBtn = e.target.closest('[data-tab]');
    if (tabBtn) {
      tab = tabBtn.dataset.tab;
      renderTab();
      return;
    }
    const manual = e.target.closest('[data-manual]');
    if (manual) {
      const i = Number(manual.dataset.manual);
      if (e.target.closest('[data-remove]')) player.removeFromManual(i);
      else player.jumpToManual(i);
      return;
    }
    const up = e.target.closest('[data-upcoming]');
    if (up) player.jumpToUpcoming(Number(up.dataset.upcoming));
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && expanded && !document.querySelector('.modal-backdrop, .menu')) collapse();
  });
  window.addEventListener('popstate', collapse);

  player.addEventListener('track', () => {
    renderCapsuleTrack();
    renderTime();
    if (expanded) {
      renderTrack();
      renderTab();
    }
  });
  // Zmieniła się okładka / naklejka / tytuł granego wydania albo domyślna naklejka — przerysuj płytę.
  const redrawRecord = () => {
    if (!player.current) return;
    renderCapsuleTrack();
    if (expanded) renderTrack();
  };
  player.addEventListener('trackinfo', redrawRecord);
  onStore('site', redrawRecord);
  player.addEventListener('queue', () => {
    if (expanded && tab === 'queue') renderTab();
  });
  player.addEventListener('state', renderState);
  player.addEventListener('time', renderTime);

  // Skróty: spacja = play/pauza, Shift+←/→ = poprzedni/następny.
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select, [contenteditable], .slider') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector('.modal-backdrop')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      player.toggle();
    } else if (e.shiftKey && e.key === 'ArrowRight') {
      player.next();
    } else if (e.shiftKey && e.key === 'ArrowLeft') {
      player.prev();
    }
  });

  renderCapsuleTrack();
  renderState();
  renderTime();
}
