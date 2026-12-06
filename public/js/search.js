import { api } from './api.js';
import { navigate } from './router.js';
import { icon } from './icons.js';
import { esc, fmtTime, coverHTML, highlightHTML, yearOf, TYPE_LABEL, debounce } from './ui.js';
import { playAlbumAt } from './actions.js';

// Wyszukiwarka w górnym pasku: wyniki w okienku pod polem.
// Klik / Enter na utworze → strona wydania + odtwarzanie od tego utworu.

const RECENT_KEY = 'search:recent';
const RECENT_MAX = 6;

function loadRecent() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
function saveRecent(q) {
  const query = q.trim();
  if (!query) return;
  const list = [query, ...loadRecent().filter((x) => x.toLowerCase() !== query.toLowerCase())].slice(0, RECENT_MAX);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* tryb prywatny */
  }
}
function removeRecent(q) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(loadRecent().filter((x) => x !== q)));
  } catch {
    /* tryb prywatny */
  }
}

export function initSearch(wrap) {
  const input = wrap.querySelector('input');
  const pop = wrap.querySelector('.search-pop');
  let items = []; // [{ kind: 'track'|'album'|'recent', data }]
  let active = -1;
  let seq = 0;
  let popularCache = null;

  const isOpen = () => !pop.hidden;
  const open = () => {
    pop.hidden = false;
    wrap.classList.add('open');
    input.setAttribute('aria-expanded', 'true');
  };
  const close = () => {
    pop.hidden = true;
    wrap.classList.remove('open');
    input.setAttribute('aria-expanded', 'false');
    active = -1;
  };

  function trackItem(t, q, sub) {
    items.push({ kind: 'track', data: t });
    const i = items.length - 1;
    return `<button type="button" class="sp-item" data-i="${i}" role="option" tabindex="-1">
      ${coverHTML(t.cover, { seed: t.albumId, cls: 'cover-sm' })}
      <span class="sp-text">
        <span class="sp-title">${highlightHTML(t.title, q)}</span>
        <span class="sp-sub">${sub}</span>
      </span>
      <span class="sp-time">${fmtTime(t.duration)}</span>
    </button>`;
  }

  function albumItem(a, q) {
    items.push({ kind: 'album', data: a });
    const i = items.length - 1;
    return `<button type="button" class="sp-item" data-i="${i}" role="option" tabindex="-1">
      ${coverHTML(a.cover, { seed: a.id, cls: 'cover-sm' })}
      <span class="sp-text">
        <span class="sp-title">${highlightHTML(a.title, q)}</span>
        <span class="sp-sub">${esc([TYPE_LABEL[a.type], yearOf(a.releaseDate)].filter(Boolean).join(' · '))}</span>
      </span>
      ${icon('chevronRight', 16, 'sp-arrow')}
    </button>`;
  }

  function section(title, body, extra = '') {
    return `<section class="sp-section"><h4 class="sp-head"><span>${title}</span>${extra}</h4>${body}</section>`;
  }

  async function renderEmpty() {
    const id = ++seq;
    items = [];
    const recent = loadRecent();
    if (!popularCache) {
      try {
        popularCache = (await api('/search?q=')).popular || [];
      } catch {
        popularCache = [];
      }
      if (id !== seq) return;
    }
    items = [];
    const recentHTML = recent.length
      ? section('Ostatnio szukane', recent.map((q) => {
        items.push({ kind: 'recent', data: q });
        const i = items.length - 1;
        return `<div class="sp-item sp-recent" data-i="${i}" role="option">
            ${icon('clock', 16, 'sp-icon')}<span class="sp-text"><span class="sp-title">${esc(q)}</span></span>
            <button type="button" class="icon-btn sp-remove" data-remove="${esc(q)}" aria-label="Usuń z historii">${icon('close', 14)}</button>
          </div>`;
      }).join(''), '<button type="button" class="sp-clear" data-clear>Wyczyść</button>')
      : '';
    const popularHTML = popularCache.length
      ? section('Popularne', popularCache.map((t) => trackItem(t, '', esc(t.albumTitle))).join(''))
      : '';
    pop.innerHTML = recentHTML + popularHTML || '<p class="sp-empty">Zacznij pisać, żeby wyszukać utwory i wydania.</p>';
    setActive(-1);
  }

  async function runSearch() {
    const q = input.value.trim();
    if (!q) return renderEmpty();
    const id = ++seq;
    let data;
    try {
      data = await api(`/search?q=${encodeURIComponent(q)}`);
    } catch {
      return;
    }
    if (id !== seq) return;
    items = [];
    const parts = [];
    if (data.tracks.length) parts.push(section('Utwory', data.tracks.map((t) => trackItem(t, q, esc(t.albumTitle))).join('')));
    if (data.albums.length) parts.push(section('Wydania', data.albums.map((a) => albumItem(a, q)).join('')));
    if (data.lyrics.length) {
      parts.push(section('W tekstach', data.lyrics.map((t) => trackItem(t, q, `<span class="sp-lyric">„${highlightHTML(t.line, q)}”</span>`)).join('')));
    }
    pop.innerHTML = parts.join('') || `<p class="sp-empty">Nic nie znaleziono dla „${esc(q)}”.</p>`;
    // Enter domyślnie gra pierwszy wynik — zaznacz go od razu.
    setActive(items.length ? 0 : -1);
  }

  function setActive(i) {
    active = i;
    pop.querySelectorAll('.sp-item').forEach((el) => el.classList.toggle('active', Number(el.dataset.i) === i));
    pop.querySelector('.sp-item.active')?.scrollIntoView({ block: 'nearest' });
  }

  function activate(i) {
    const item = items[i];
    if (!item) return;
    if (item.kind === 'recent') {
      input.value = item.data;
      input.focus();
      runSearch();
      return;
    }
    saveRecent(input.value);
    close();
    input.blur();
    if (item.kind === 'track') {
      const t = item.data;
      navigate(`/album/${t.albumId}`);
      playAlbumAt(t.albumId, t.id);
    } else {
      navigate(`/album/${item.data.id}`);
    }
  }

  const search = debounce(runSearch, 160);

  input.addEventListener('focus', () => {
    open();
    if (input.value.trim()) runSearch();
    else renderEmpty();
  });
  input.addEventListener('input', () => {
    open();
    search();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen()) open();
      if (!items.length) return;
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      setActive((active + dir + items.length) % items.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // Enter: zaznaczony wynik, a jeśli nic nie zaznaczono — pierwszy utwór.
      const i = active >= 0 ? active : items.findIndex((x) => x.kind === 'track');
      activate(i);
    } else if (e.key === 'Escape') {
      if (input.value) {
        input.value = '';
        renderEmpty();
      } else {
        close();
        input.blur();
      }
    }
  });

  pop.addEventListener('mousedown', (e) => e.preventDefault()); // nie zabieraj fokusu polu
  pop.addEventListener('mousemove', (e) => {
    const el = e.target.closest('.sp-item');
    if (el && Number(el.dataset.i) !== active) setActive(Number(el.dataset.i));
  });
  pop.addEventListener('click', (e) => {
    const remove = e.target.closest('[data-remove]');
    if (remove) {
      removeRecent(remove.dataset.remove);
      renderEmpty();
      return;
    }
    if (e.target.closest('[data-clear]')) {
      localStorage.removeItem(RECENT_KEY);
      renderEmpty();
      return;
    }
    const el = e.target.closest('.sp-item');
    if (el) activate(Number(el.dataset.i));
  });

  document.addEventListener('mousedown', (e) => {
    if (isOpen() && !wrap.contains(e.target)) close();
  });
  input.addEventListener('blur', () => setTimeout(() => {
    if (document.activeElement !== input) close();
  }, 120));
}
