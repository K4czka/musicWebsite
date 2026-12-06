import { esc, emptyState } from './ui.js';

const routes = [];
let renderId = 0;
let cleanup = null;
// Widok może sam obsłużyć zmianę samych parametrów (?typ=...) bez ponownego budowania strony.
let currentPath = null;
let queryHandler = null;

/**
 * Rejestruje widok. Wzorzec: '/album/:id'.
 * Handler dostaje { view, params, query, onMount, onQueryChange }.
 * onQueryChange(fn): fn(searchParams) jest wołane, gdy zmienia się tylko query (ta sama ścieżka).
 */
export function route(pattern, handler) {
  const keys = [];
  const source = pattern.replace(/\/:(\w+)/g, (_, key) => {
    keys.push(key);
    return '/([^/]+)';
  });
  routes.push({ re: new RegExp(`^${source}/?$`), keys, handler });
}

export async function render() {
  const id = ++renderId;
  const url = new URL(location.href);
  const root = document.getElementById('view');

  cleanup?.();
  cleanup = null;
  queryHandler = null;
  let pendingQueryHandler = null;
  document.dispatchEvent(new CustomEvent('route', { detail: url.pathname }));

  const match = routes
    .map((r) => ({ r, m: url.pathname.match(r.re) }))
    .find((x) => x.m);

  const container = document.createElement('div');
  container.className = 'view-inner';
  const mounted = [];

  // Pokazuj spinner tylko, jeśli ładowanie trwa dłużej.
  const spinnerTimer = setTimeout(() => {
    if (id === renderId) root.replaceChildren(Object.assign(document.createElement('div'), { className: 'loading', innerHTML: '<div class="spinner"></div>' }));
  }, 180);

  let result = null;
  try {
    if (!match) {
      container.innerHTML = emptyState({
        iconName: 'search',
        title: 'Nie znaleziono strony',
        text: 'Ten adres nie istnieje.',
        action: '<a class="btn btn-primary" href="/">Wróć na start</a>',
      });
    } else {
      const params = {};
      match.r.keys.forEach((k, i) => (params[k] = decodeURIComponent(match.m[i + 1])));
      result = await match.r.handler({
        view: container,
        params,
        query: url.searchParams,
        onMount: (fn) => mounted.push(fn),
        onQueryChange: (fn) => {
          pendingQueryHandler = fn;
        },
        isCurrent: () => id === renderId,
      });
    }
  } catch (err) {
    container.innerHTML = emptyState({
      iconName: 'close',
      title: err.status === 404 ? 'Nie znaleziono' : 'Nie udało się wczytać strony',
      text: err.message,
      action: '<a class="btn btn-primary" href="/">Wróć na start</a>',
    });
  }
  clearTimeout(spinnerTimer);

  if (id !== renderId) {
    if (typeof result === 'function') result();
    return;
  }
  root.replaceChildren(container);
  cleanup = typeof result === 'function' ? result : null;
  currentPath = url.pathname;
  queryHandler = pendingQueryHandler;
  mounted.forEach((fn) => fn());
}

// Ta sama ścieżka, inne parametry, a widok umie to obsłużyć — bez przebudowy strony.
function handledInPlace() {
  const url = new URL(location.href);
  return url.pathname === currentPath && queryHandler && queryHandler(url.searchParams) !== false;
}

export function navigate(url, { replace = false } = {}) {
  const current = location.pathname + location.search;
  if (url !== current) history[replace ? 'replaceState' : 'pushState'](null, '', url);
  if (handledInPlace()) return Promise.resolve();
  if (!replace) window.scrollTo(0, 0);
  return render();
}

export const refresh = () => render();

export function initRouter() {
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    // Przyciski wewnątrz linków (np. "odtwórz" na karcie albumu) nie nawigują.
    if (e.target.closest('button')) return;
    const a = e.target.closest('a[href]');
    if (!a || a.target || a.hasAttribute('download')) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin) return;
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) return;
    e.preventDefault();
    navigate(url.pathname + url.search);
  });
  window.addEventListener('popstate', () => {
    if (!handledInPlace()) render();
  });
}

export const linkTo = (href, text, cls = '') => `<a href="${esc(href)}" class="${cls}">${esc(text)}</a>`;
