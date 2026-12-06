import { icon } from './icons.js';

// ---------- Formatowanie ----------

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

export function fmtTime(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export function fmtTotal(seconds) {
  const raw = Number(seconds) || 0;
  if (raw < 60) return `${Math.floor(raw)} s`;
  const s = Math.round(raw);
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} godz. ${m % 60} min`;
}

const NUM = new Intl.NumberFormat('pl-PL');
export const fmtNum = (n) => NUM.format(Number(n) || 0);

export function plural(n, one, few, many) {
  if (n === 1) return one;
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
  return many;
}

export const tracksLabel = (n) => `${n} ${plural(n, 'utwór', 'utwory', 'utworów')}`;
export const playsLabel = (n) => `${fmtNum(n)} ${plural(n, 'odtworzenie', 'odtworzenia', 'odtworzeń')}`;

export const TYPE_LABEL = { album: 'Album', ep: 'EP', single: 'Singiel' };

export function fmtDate(value, opts = { day: 'numeric', month: 'long', year: 'numeric' }) {
  if (!value) return '';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : new Date(value);
  return date.toLocaleDateString('pl-PL', opts);
}

export function fmtDateTime(value) {
  if (!value) return '';
  return new Date(value).toLocaleString('pl-PL', {
    day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

export const yearOf = (date) => (date ? String(date).slice(0, 4) : '');

// ---------- DOM ----------

export function h(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html.trim();
  return tpl.content.firstElementChild;
}

export function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// ---------- Okładki ----------

export function coverHTML(url, { seed = 0, cls = '', alt = '' } = {}) {
  if (url) return `<img class="cover ${cls}" src="${esc(url)}" alt="${esc(alt)}" loading="lazy" draggable="false">`;
  const hue = (Number(seed) * 67) % 360;
  return `<div class="cover cover-ph ${cls}" style="--ph-hue:${hue}">${icon('music', 28)}</div>`;
}

export function mosaicHTML(covers, seed = 0, cls = '') {
  if (!covers?.length) return coverHTML(null, { seed, cls });
  if (covers.length < 4) return coverHTML(covers[0], { cls });
  return `<div class="cover mosaic ${cls}">${covers.map((c) => `<img src="${esc(c)}" alt="" loading="lazy">`).join('')}</div>`;
}

// Średni kolor okładki — do tła nagłówka albumu.
const colorCache = new Map();
export function dominantColor(url) {
  if (!url) return Promise.resolve(null);
  if (colorCache.has(url)) return colorCache.get(url);
  const promise = new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 12;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, 12, 12);
        const data = ctx.getImageData(0, 0, 12, 12).data;
        let r = 0, g = 0, b = 0, n = 0;
        for (let i = 0; i < data.length; i += 4) {
          r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
        }
        r /= n; g /= n; b /= n;
        // Przyciemnij jasne kolory, żeby biały tekst był czytelny.
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const k = lum > 120 ? 120 / lum : 1;
        resolve(`rgb(${Math.round(r * k)}, ${Math.round(g * k)}, ${Math.round(b * k)})`);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
  colorCache.set(url, promise);
  return promise;
}

// ---------- Powiadomienia ----------

export function toast(message, kind = 'info') {
  const root = document.getElementById('toasts');
  const el = h(`<div class="toast toast-${kind}" role="status">${esc(message)}</div>`);
  root.append(el);
  el.classList.add('show');
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  }, kind === 'error' ? 4500 : 2800);
}

export function toastError(err) {
  toast(err?.message || 'Coś poszło nie tak', 'error');
}

// ---------- Okna dialogowe ----------

export function openModal({ title, body, wide = false, onClose }) {
  const root = document.getElementById('modal-root');
  const el = h(`
    <div class="modal-backdrop">
      <div class="modal ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="modal-head">
          <h2>${esc(title)}</h2>
          <button class="icon-btn" data-close aria-label="Zamknij">${icon('close')}</button>
        </div>
        <div class="modal-body"></div>
      </div>
    </div>`);
  const bodyEl = el.querySelector('.modal-body');
  if (typeof body === 'string') bodyEl.innerHTML = body;
  else if (body) bodyEl.append(body);

  const previouslyFocused = document.activeElement;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    el.classList.remove('show');
    setTimeout(() => el.remove(), 180);
    previouslyFocused?.focus?.();
    onClose?.();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKey, true);
  el.addEventListener('mousedown', (e) => {
    if (e.target === el) close();
  });
  el.querySelector('[data-close]').addEventListener('click', close);

  root.append(el);
  (el.querySelector('[autofocus]') || el.querySelector('input, textarea, select, button.btn'))?.focus();
  el.classList.add('show');
  return { el, body: bodyEl, close };
}

export function confirmDialog({ title, text, confirmText = 'Usuń', danger = true }) {
  return new Promise((resolve) => {
    let result = false;
    const modal = openModal({
      title,
      body: `<p class="muted">${esc(text)}</p>
        <div class="form-actions">
          <button class="btn btn-ghost" data-cancel>Anuluj</button>
          <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-ok>${esc(confirmText)}</button>
        </div>`,
      onClose: () => resolve(result),
    });
    modal.body.querySelector('[data-cancel]').onclick = () => modal.close();
    const ok = modal.body.querySelector('[data-ok]');
    ok.onclick = () => {
      result = true;
      modal.close();
    };
    setTimeout(() => ok.focus(), 30);
  });
}

export function promptDialog({ title, label, value = '', confirmText = 'Zapisz', maxLength = 100 }) {
  return new Promise((resolve) => {
    let result = null;
    const modal = openModal({
      title,
      body: `<form class="form">
          <label class="field"><span>${esc(label)}</span>
            <input name="value" value="${esc(value)}" maxlength="${maxLength}" required autofocus>
          </label>
          <div class="form-actions">
            <button type="button" class="btn btn-ghost" data-cancel>Anuluj</button>
            <button class="btn btn-primary">${esc(confirmText)}</button>
          </div>
        </form>`,
      onClose: () => resolve(result),
    });
    const form = modal.body.querySelector('form');
    const input = form.elements.value;
    setTimeout(() => input.select(), 30);
    modal.body.querySelector('[data-cancel]').onclick = () => modal.close();
    form.onsubmit = (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (!v) return;
      result = v;
      modal.close();
    };
  });
}

// ---------- Menu kontekstowe ----------

let activeMenu = null;
export function closeMenu() {
  activeMenu?.();
  activeMenu = null;
}

/**
 * items: [{ label, icon, onClick, danger, disabled }] lub 'sep'
 * at: element (menu pod nim) lub {x, y}
 */
export function openMenu(at, items) {
  closeMenu();
  const el = h(`<div class="menu" role="menu"></div>`);
  for (const item of items) {
    if (!item) continue;
    if (item === 'sep') {
      el.append(h('<div class="menu-sep"></div>'));
      continue;
    }
    const btn = h(`<button class="menu-item ${item.danger ? 'danger' : ''}" role="menuitem" ${item.disabled ? 'disabled' : ''}>
        ${item.icon ? icon(item.icon, 18) : ''}<span>${esc(item.label)}</span></button>`);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMenu();
      item.onClick?.();
    });
    el.append(btn);
  }
  document.getElementById('menu-root').append(el);

  const rect = el.getBoundingClientRect();
  let x, y;
  if (at instanceof Element) {
    const r = at.getBoundingClientRect();
    x = r.right - rect.width;
    y = r.bottom + 4;
    if (y + rect.height > window.innerHeight - 8) y = r.top - rect.height - 4;
  } else {
    ({ x, y } = at);
    if (y + rect.height > window.innerHeight - 8) y = y - rect.height;
  }
  x = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
  y = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  el.classList.add('show');

  const onDown = (e) => {
    if (!el.contains(e.target)) closeMenu();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') closeMenu();
  };
  setTimeout(() => {
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', closeMenu);
    window.addEventListener('scroll', closeMenu, { passive: true });
  });
  activeMenu = () => {
    el.remove();
    document.removeEventListener('mousedown', onDown);
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', closeMenu);
    window.removeEventListener('scroll', closeMenu);
  };
}

// ---------- Suwak (postęp / głośność) ----------

export function makeSlider(el, { onInput, onCommit, step = 0.01 }) {
  el.classList.add('slider');
  el.setAttribute('role', 'slider');
  el.tabIndex = 0;
  el.innerHTML = '<div class="slider-track"><div class="slider-fill"></div></div><div class="slider-thumb"></div>';
  let value = 0;
  let dragging = false;

  const render = (v) => el.style.setProperty('--value', `${v * 100}%`);
  const fromEvent = (e) => {
    const r = el.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  };

  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    value = fromEvent(e);
    render(value);
    onInput?.(value);
  });
  el.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    value = fromEvent(e);
    render(value);
    onInput?.(value);
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    el.classList.remove('dragging');
    onCommit?.(value);
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('keydown', (e) => {
    const delta = { ArrowRight: step * 5, ArrowUp: step * 5, ArrowLeft: -step * 5, ArrowDown: -step * 5 }[e.key];
    if (delta === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    value = Math.min(1, Math.max(0, value + delta));
    render(value);
    onInput?.(value);
    onCommit?.(value);
  });

  return {
    set(v) {
      if (dragging) return;
      value = Math.min(1, Math.max(0, Number(v) || 0));
      render(value);
    },
    get dragging() {
      return dragging;
    },
  };
}

export function emptyState({ iconName = 'music', title, text = '', action = '' }) {
  return `<div class="empty">
    <div class="empty-icon">${icon(iconName, 32)}</div>
    <h3>${esc(title)}</h3>
    ${text ? `<p class="muted">${esc(text)}</p>` : ''}
    ${action}
  </div>`;
}

// ---------- Wyszukiwanie: dopasowanie bez polskich znaków ----------

export const normalize = (value) => String(value ?? '')
  .toLocaleLowerCase('pl')
  .replace(/ł/g, 'l')
  .normalize('NFD')
  .replace(/[̀-ͯ]/g, '');

/** Tekst z podświetlonym (<mark>) fragmentem pasującym do zapytania — ignoruje wielkość liter i ogonki. */
export function highlightHTML(text, query) {
  const q = normalize(String(query ?? '').trim());
  const chars = [...String(text ?? '')];
  if (!q) return esc(text);
  let norm = '';
  const map = [];
  chars.forEach((ch, i) => {
    for (const c of normalize(ch)) {
      norm += c;
      map.push(i);
    }
  });
  const at = norm.indexOf(q);
  if (at < 0) return esc(text);
  const start = map[at];
  const end = map[at + q.length - 1] + 1;
  return `${esc(chars.slice(0, start).join(''))}<mark>${esc(chars.slice(start, end).join(''))}</mark>${esc(chars.slice(end).join(''))}`;
}

// ---------- Kolory z okładki ----------

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}

const paletteCache = new Map();
/**
 * Kolory okładki do wyróżnień: najczęstszy wyraźny odcień (histogram barw ważony nasyceniem),
 * a nie średnia wszystkich pikseli — ta przy kilku kolorach daje szaroburą mieszankę.
 * Zwraca { line, glow }: jasny kolor na ramki/akcenty i ciemniejszy na poświatę tła.
 */
export function coverPalette(url) {
  if (!url) return Promise.resolve(null);
  if (paletteCache.has(url)) return paletteCache.get(url);
  const promise = new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const size = 32;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;
        const BINS = 24;
        const bins = Array.from({ length: BINS }, () => ({ w: 0, h: 0, s: 0 }));
        let satSum = 0;
        let n = 0;
        for (let i = 0; i < data.length; i += 4) {
          const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
          n++;
          satSum += s;
          if (l < 0.05 || l > 0.95) continue;
          const w = s * (1 - Math.abs(l - 0.5));
          const bin = bins[Math.min(BINS - 1, Math.floor(h * BINS))];
          bin.w += w;
          bin.h += h * w;
          bin.s += s * w;
        }
        const best = bins.reduce((a, b) => (b.w > a.w ? b : a));
        // Prawie szara okładka — zostajemy przy neutralnych szarościach.
        if (satSum / n < 0.12 || best.w === 0) {
          resolve({ line: 'hsl(0 0% 62%)', glow: 'hsl(0 0% 22%)' });
          return;
        }
        const hue = Math.round((best.h / best.w) * 360);
        const sat = best.s / best.w;
        resolve({
          line: `hsl(${hue} ${Math.round(Math.min(0.85, Math.max(0.4, sat)) * 100)}% 58%)`,
          glow: `hsl(${hue} ${Math.round(Math.min(0.7, Math.max(0.3, sat * 0.85)) * 100)}% 24%)`,
        });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
  paletteCache.set(url, promise);
  return promise;
}
