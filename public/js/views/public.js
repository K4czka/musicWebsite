import { api } from '../api.js';
import { store, isAdmin } from '../store.js';
import { player } from '../player.js';
import { navigate, refresh } from '../router.js';
import { icon } from '../icons.js';
import {
  esc, fmtTotal, fmtDate, fmtDateTime, playsLabel, tracksLabel, yearOf, TYPE_LABEL, plural,
  dominantColor, coverPalette, emptyState,
} from '../ui.js';
import {
  renderTrackList, recordArtHTML, playButtonHTML, bindPlayButton, releaseCardHTML, bindReleaseCards,
} from '../components.js';
import * as actions from '../actions.js';

// ---------- Strona startowa: dyskografia (portfolio) ----------

// Albumy i EP są w jednym filtrze; stare linki ?typ=album / ?typ=ep nadal działają.
// rest — nagłówek siatki pod „Najnowszym wydaniem”; all — gdy jego miejsce zajmuje zapowiedź premiery.
const FILTERS = [
  { key: '', label: 'Wszystko', types: null, rest: 'Wcześniejsze wydania', all: 'Wszystkie wydania' },
  { key: 'albumy', label: 'Albumy i EP', types: ['album', 'ep'], rest: 'Wcześniejsze albumy i EP', all: 'Albumy i EP' },
  { key: 'single', label: 'Single', types: ['single'], rest: 'Wcześniejsze single', all: 'Single' },
];
const LEGACY_FILTERS = { album: 'albumy', ep: 'albumy' };
const FEATURED_TRACKS = 5;
// Bez okładki (lub gdy nie da się jej odczytać) — neutralne szarości.
const DEFAULT_PALETTE = { line: 'hsl(0 0% 62%)', glow: 'hsl(0 0% 22%)' };

function featuredHTML(album, { palette }) {
  const url = `/album/${album.id}`;
  return `<section class="featured" style="--tint: ${palette.glow}; --tint-line: ${palette.line}" aria-label="Najnowsze wydanie">
    <div class="featured-art">
      ${recordArtHTML(album, { cls: 'record-art-feat out', playButton: false })}
    </div>
    <div class="featured-info">
      <p class="eyebrow">Najnowsze wydanie · ${TYPE_LABEL[album.type]}</p>
      <h2 class="featured-title"><a href="${url}">${esc(album.title)}</a></h2>
      <p class="featured-date">${icon('calendar', 15)} ${esc(fmtDate(album.releaseDate))}
        <span class="dot">·</span>${tracksLabel(album.trackCount)}${album.duration ? `, ${fmtTotal(album.duration)}` : ''}</p>
      ${album.description ? `<p class="featured-desc">${esc(album.description)}</p>` : ''}
      <div class="featured-tracks"></div>
      ${album.trackCount > FEATURED_TRACKS
        ? `<a class="link featured-more" href="${url}">Pokaż wszystkie utwory (${album.trackCount}) ${icon('chevronRight', 14)}</a>` : ''}
    </div>
  </section>`;
}

// ---------- Zapowiedzi zaplanowanych premier ----------

const pad2 = (n) => String(n).padStart(2, '0');

function countdownParts(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return {
    d: Math.floor(total / 86400),
    h: Math.floor((total % 86400) / 3600),
    m: Math.floor((total % 3600) / 60),
    s: total % 60,
  };
}

function countdownHTML(publishAt) {
  const { d, h, m, s } = countdownParts(new Date(publishAt) - Date.now());
  const unit = (key, value, label) =>
    `<span class="cd-unit"><span class="cd-num" data-cd="${key}">${value}</span><span class="cd-label" data-cd-label="${key}">${label}</span></span>`;
  return `<div class="countdown" role="timer" aria-live="off" data-countdown="${esc(publishAt)}">
    ${unit('d', d, plural(d, 'dzień', 'dni', 'dni'))}${unit('h', pad2(h), 'godz.')}${unit('m', pad2(m), 'min')}${unit('s', pad2(s), 'sek.')}
  </div>`;
}

// Zapowiedź zajmuje miejsce „Najnowszego wydania”: ten sam układ, płyta jeszcze w okładce.
function announceHTML(album, palette) {
  const p = palette || DEFAULT_PALETTE;
  return `<section class="featured announce" data-type="${album.type}" style="--tint: ${p.glow}; --tint-line: ${p.line}"
      aria-label="Zapowiedź premiery: ${esc(album.title)}">
    <div class="featured-art">
      ${recordArtHTML(album, { cls: 'record-art-feat record-art-teaser', playButton: false })}
    </div>
    <div class="featured-info">
      <p class="eyebrow"><span class="live-dot" aria-hidden="true"></span>Premiera wkrótce · ${TYPE_LABEL[album.type]}</p>
      <h2 class="featured-title">${esc(album.title)}</h2>
      <p class="featured-date">${icon('calendar', 15)}
        <time datetime="${esc(album.publishAt)}">${esc(fmtDateTime(album.publishAt))}</time>
        ${album.trackCount ? `<span class="dot">·</span>${tracksLabel(album.trackCount)}` : ''}
        ${isAdmin() ? `<a class="link announce-edit" href="/admin/wydania/${album.id}">${icon('edit', 13)} Edytuj</a>` : ''}</p>
      ${album.description ? `<p class="featured-desc">${esc(album.description)}</p>` : ''}
      ${countdownHTML(album.publishAt)}
      <p class="announce-note">${album.trackCount === 1 ? 'Utwór pojawi się' : 'Utwory pojawią się'} tutaj w chwili premiery.</p>
    </div>
  </section>`;
}

// Odlicza co sekundę; gdy premiera nadejdzie, przebudowuje stronę (zapowiedź → zwykłe wydanie).
let lastPremiereRefresh = 0;
function startCountdowns(root) {
  const tick = () => {
    let due = false;
    root.querySelectorAll('[data-countdown]').forEach((el) => {
      const left = new Date(el.dataset.countdown) - Date.now();
      if (left <= 0) due = true;
      const parts = countdownParts(left);
      for (const key of ['d', 'h', 'm', 's']) {
        const text = key === 'd' ? String(parts.d) : pad2(parts[key]);
        const num = el.querySelector(`[data-cd="${key}"]`);
        if (num.textContent !== text) num.textContent = text;
      }
      el.querySelector('[data-cd-label="d"]').textContent = plural(parts.d, 'dzień', 'dni', 'dni');
    });
    // Mały zapas na różnicę zegarów; nie częściej niż co 15 s, gdyby serwer jeszcze nie „widział” premiery.
    if (due && Date.now() - lastPremiereRefresh > 15000) {
      lastPremiereRefresh = Date.now();
      setTimeout(refresh, 1500);
    }
  };
  const timer = setInterval(tick, 1000);
  return () => clearInterval(timer);
}

export async function homeView({ view, query, onQueryChange }) {
  // /upcoming może nie istnieć na starszym serwerze (przed restartem) — wtedy po prostu bez zapowiedzi.
  const [all, upcoming] = await Promise.all([api('/albums'), api('/upcoming').catch(() => [])]);
  const palettesPromise = Promise.all(upcoming.map((a) => coverPalette(a.cover).catch(() => null)));

  if (!all.length) {
    const palettes = await palettesPromise;
    view.innerHTML = `<div class="page page-wide">
      ${upcoming.map((a, i) => announceHTML(a, palettes[i])).join('')}
      ${emptyState({
        iconName: 'disc',
        title: upcoming.length ? 'Pierwsze wydanie już niedługo' : 'Półka jest jeszcze pusta',
        text: upcoming.length ? 'Zajrzyj tu w dniu premiery.' : 'Pierwsze płyty pojawią się tu wkrótce.',
        action: isAdmin() ? '<a class="btn btn-primary" href="/admin/wydania/nowe">Dodaj wydanie</a>' : '',
      })}</div>`;
    return upcoming.length ? startCountdowns(view) : undefined;
  }

  const filterFor = (typ) => FILTERS.find((f) => f.key === (LEGACY_FILTERS[typ] ?? typ)) ?? FILTERS[0];
  const inFilter = (f) => (f.types ? all.filter((a) => f.types.includes(a.type)) : all);
  const visibleFilters = FILTERS.filter((f) => !f.types || inFilter(f).length);

  // Utwory i kolory okładki wyróżnionego wydania — pobierane raz i trzymane w pamięci,
  // żeby zmiana filtra podmieniała panel od razu, bez mrugnięcia.
  const featuredCache = new Map();
  const featuredData = (album) => {
    if (!featuredCache.has(album.id)) {
      featuredCache.set(album.id, Promise.all([api(`/albums/${album.id}`), coverPalette(album.cover)])
        .then(([data, palette]) => ({ tracks: data.tracks, palette: palette || DEFAULT_PALETTE })));
    }
    return featuredCache.get(album.id);
  };

  let filter = filterFor(query.get('typ') || '');
  const initialFeatured = inFilter(filter)[0] ?? all[0];
  const [initialData, palettes] = await Promise.all([featuredData(initialFeatured), palettesPromise]);

  // Wszystkie karty są w siatce od początku; filtr tylko je ukrywa/pokazuje.
  view.innerHTML = `
    <div class="page page-wide">
      <header class="page-head disco-head">
        <h1 class="page-title">Dyskografia</h1>
        <nav class="filters" aria-label="Filtr wydań">
          ${visibleFilters.map((f) => `
            <a class="filter" data-filter="${f.key}" href="/${f.key ? `?typ=${f.key}` : ''}">
              ${f.label}<sup>${inFilter(f).length}</sup>
            </a>`).join('')}
        </nav>
      </header>
      ${upcoming.map((a, i) => announceHTML(a, palettes[i])).join('')}
      <div class="featured-slot"></div>
      <h2 class="grid-title"></h2>
      <div class="release-grid">${all.map(releaseCardHTML).join('')}</div>
    </div>`;

  const slot = view.querySelector('.featured-slot');
  const gridTitle = view.querySelector('.grid-title');
  let shownFeatured = null;

  function showFeatured(album, data, animate) {
    shownFeatured = album.id;
    slot.innerHTML = featuredHTML(album, data);
    const list = slot.querySelector('.featured-tracks');
    if (data.tracks.length) {
      // Odtwarzane jest całe wydanie; CSS pokazuje tylko pierwsze FEATURED_TRACKS wierszy.
      renderTrackList(list, data.tracks, {
        context: { name: album.title, url: `/album/${album.id}` },
        showAlbum: false,
        showCover: false,
        showHeader: false,
        numbering: 'track',
      });
      list.classList.add('compact');
    }
    if (animate) slot.firstElementChild.classList.add('fade-in');
  }

  let seq = 0;
  async function applyFilter(next, animate) {
    filter = next;
    view.querySelectorAll('.filter').forEach((a) => {
      const active = a.dataset.filter === filter.key;
      a.classList.toggle('active', active);
      if (active) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    // Zapowiedź premiery pasująca do filtra zastępuje „Najnowsze wydanie” — wtedy wszystkie wydania są w siatce.
    let announcing = false;
    view.querySelectorAll('.announce').forEach((el) => {
      el.hidden = Boolean(filter.types) && !filter.types.includes(el.dataset.type);
      if (!el.hidden) announcing = true;
    });
    const wasHidden = slot.hidden;
    slot.hidden = announcing;

    const list = inFilter(filter);
    const gridIds = new Set((announcing ? list : list.slice(1)).map((a) => a.id));
    view.querySelectorAll('.release-card').forEach((card) => {
      card.hidden = !gridIds.has(Number(card.dataset.album));
    });
    gridTitle.textContent = announcing ? filter.all : filter.rest;
    gridTitle.hidden = !gridIds.size;
    if (announcing) return;

    const featured = list[0];
    if (featured && featured.id === shownFeatured && wasHidden && animate) {
      // Ten sam panel wraca po filtrze z zapowiedzią — tylko delikatne pojawienie się.
      const panel = slot.firstElementChild;
      panel.classList.remove('fade-in');
      void panel.offsetWidth;
      panel.classList.add('fade-in');
    }
    if (featured && featured.id !== shownFeatured) {
      const id = ++seq;
      const data = await featuredData(featured);
      if (id !== seq) return;
      showFeatured(featured, data, animate);
    }
  }

  showFeatured(initialFeatured, initialData, false);
  await applyFilter(filter, false);
  bindReleaseCards(view, { navigate, actions });

  // Wczytaj z wyprzedzeniem wyróżnione wydania pozostałych filtrów.
  visibleFilters.forEach((f) => {
    const first = inFilter(f)[0];
    if (first) featuredData(first).catch(() => {});
  });

  // Klik w filtr zmienia tylko ?typ= — router woła to zamiast przebudowywać stronę.
  onQueryChange((params) => {
    applyFilter(filterFor(params.get('typ') || ''), true);
  });

  return upcoming.length ? startCountdowns(view) : undefined;
}

// ---------- Wydanie (album / EP / singiel) ----------

export async function albumView({ view, params }) {
  const { album, tracks } = await api(`/albums/${encodeURIComponent(params.id)}`);
  const url = `/album/${album.id}`;
  const admin = isAdmin();

  const statusBanner = album.status === 'draft'
    ? `<div class="banner banner-muted">${icon('eye', 18)} Szkic — to wydanie jest niewidoczne dla słuchaczy.</div>`
    : album.status === 'scheduled'
      ? `<div class="banner banner-warn">${icon('calendar', 18)} Zaplanowana premiera: ${esc(fmtDateTime(album.publishAt))}. Do tego czasu widzisz je tylko Ty.</div>`
      : '';

  view.innerHTML = `
    <div class="page">
      <a class="back-link" href="/">${icon('chevronLeft', 16)} Dyskografia</a>
      ${admin ? statusBanner : ''}
      <section class="release-head">
        ${recordArtHTML(album, { cls: 'record-art-lg out', playButton: false })}
        <div class="release-info">
          <p class="eyebrow">${TYPE_LABEL[album.type]}${album.releaseDate ? ` · ${yearOf(album.releaseDate)}` : ''}</p>
          <h1 class="release-title ${album.title.length > 22 ? 'long' : ''}">${esc(album.title)}</h1>
          <p class="release-meta">
            ${tracksLabel(album.trackCount)}${album.duration ? ` · ${fmtTotal(album.duration)}` : ''} · ${playsLabel(album.plays)}
          </p>
          <div class="actions-bar">
            ${tracks.length ? playButtonHTML(url) : ''}
            ${tracks.length > 1 ? `<button class="btn btn-ghost" data-shuffle-play>${icon('shuffle', 16)} Losowo</button>` : ''}
            ${admin ? `<a class="btn btn-ghost" href="/admin/wydania/${album.id}">${icon('edit', 16)} Edytuj</a>` : ''}
          </div>
        </div>
      </section>
      <div class="release-tracks"></div>
      <footer class="release-foot">
        ${album.releaseDate ? `<p class="muted">Wydano ${esc(fmtDate(album.releaseDate))}</p>` : ''}
        ${album.description ? `<p class="release-desc">${esc(album.description)}</p>` : ''}
        <p class="muted small">℗ ${esc(store.site.name)}</p>
      </footer>
    </div>`;

  if (tracks.length) {
    renderTrackList(view.querySelector('.release-tracks'), tracks, {
      context: { name: album.title, url },
      showAlbum: false,
      showCover: false,
      numbering: 'track',
    });
    bindPlayButton(view, url, () => tracks, album.title);
    view.querySelector('[data-shuffle-play]')?.addEventListener('click', () => {
      if (!player.shuffle) player.toggleShuffle();
      player.playContext(tracks, Math.floor(Math.random() * tracks.length), { name: album.title, url });
    });
  } else {
    view.querySelector('.release-tracks').innerHTML = emptyState({ title: 'Brak utworów', text: 'To wydanie nie ma jeszcze utworów.' });
  }

  const color = await dominantColor(album.cover);
  view.querySelector('.page').style.setProperty('--tint', color || 'rgba(255, 255, 255, 0.12)');
}
