import { api } from './api.js';
import { store, on, loadMe, isAdmin } from './store.js';
import { route, initRouter, render, navigate } from './router.js';
import { icon } from './icons.js';
import { esc, openMenu } from './ui.js';
import { applySite } from './site.js';
import { initNowPlaying } from './nowplaying.js';
import { initGlobalUI } from './components.js';
import { openAuth, logout } from './authui.js';
import { showLoginGate, showInviteGate, showResetGate } from './gate.js';
import { initSearch } from './search.js';
import { homeView, albumView } from './views/public.js';
import { likesView, playlistView, libraryView } from './views/library.js';
import {
  adminDashboardView, adminReleasesView, adminReleaseView, adminSettingsView, adminUsersView,
} from './views/admin.js';

// ---------- Górny pasek: logo, stałe wyszukiwanie, konto ----------

const LOGO = `<svg class="logo-disc" viewBox="0 0 32 32" aria-hidden="true">
  <circle cx="16" cy="16" r="15" class="logo-vinyl"/>
  <circle cx="16" cy="16" r="11.5" class="logo-groove"/>
  <circle cx="16" cy="16" r="8.5" class="logo-groove"/>
  <circle cx="16" cy="16" r="5.2" class="logo-label"/>
  <circle cx="16" cy="16" r="1.3" class="logo-hole"/>
</svg>`;

function renderTopbar() {
  const el = document.getElementById('topbar');
  el.innerHTML = `
    <div class="topbar-inner">
      <a href="/" class="logo" aria-label="Dyskografia">${LOGO}</a>
      <div class="search-wrap">
        <label class="search-bar">
          ${icon('search', 18)}
          <input type="search" id="search-input" placeholder="Szukaj utworów, wydań, tekstów…" autocomplete="off"
            aria-label="Szukaj" role="combobox" aria-expanded="false" aria-controls="search-pop">
          <kbd class="search-kbd" title="Skrót klawiszowy">/</kbd>
        </label>
        <div class="search-pop" id="search-pop" role="listbox" hidden></div>
      </div>
      <nav class="top-actions">
        ${store.user ? `
          <a href="/biblioteka" class="top-link" data-nav>${icon('library', 20)}<span>Biblioteka</span></a>
          <button class="user-chip" data-user-menu aria-label="Menu konta">
            <span class="user-avatar">${esc(store.user.username.charAt(0).toUpperCase())}</span>
            <span class="user-name">${esc(store.user.username)}</span>
            ${icon('chevronDown', 14)}
          </button>` : `
          <button class="btn btn-ghost btn-small" data-login>Zaloguj się</button>`}
      </nav>
    </div>`;

  el.querySelector('[data-login]')?.addEventListener('click', () => openAuth('login'));
  const userBtn = el.querySelector('[data-user-menu]');
  userBtn?.addEventListener('click', () => openMenu(userBtn, [
    { label: 'Ulubione utwory', icon: 'heart', onClick: () => navigate('/ulubione') },
    { label: 'Biblioteka i playlisty', icon: 'library', onClick: () => navigate('/biblioteka') },
    isAdmin() ? { label: 'Panel admina', icon: 'settings', onClick: () => navigate('/admin') } : null,
    'sep',
    { label: 'Wyloguj się', icon: 'logout', onClick: logout },
  ]));
  initSearch(el.querySelector('.search-wrap'));
}

function markActive() {
  const path = location.pathname;
  document.querySelectorAll('[data-nav]').forEach((a) => {
    const href = a.getAttribute('href');
    a.classList.toggle('active', href === '/' ? path === '/' : path === href || path.startsWith(`${href}/`));
  });
  document.body.classList.toggle('is-admin-page', path.startsWith('/admin'));
}

// Klawisz "/" przenosi do wyszukiwania.
document.addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.target.closest('input, textarea, select, [contenteditable]')) return;
  if (document.querySelector('.modal-backdrop')) return;
  e.preventDefault();
  document.getElementById('search-input')?.focus();
});

// ---------- Trasy ----------

route('/', homeView);
route('/dyskografia', () => navigate('/', { replace: true }));
route('/album/:id', albumView);
route('/szukaj', () => navigate('/', { replace: true }));
route('/ulubione', likesView);
route('/playlista/:id', playlistView);
route('/biblioteka', libraryView);
route('/admin', adminDashboardView);
route('/admin/wydania', adminReleasesView);
route('/admin/wydania/:id', adminReleaseView);
route('/admin/uzytkownicy', adminUsersView);
route('/admin/ustawienia', adminSettingsView);

// ---------- Start ----------

async function boot() {
  const [site] = await Promise.all([api('/site'), loadMe().catch(() => {})]);
  applySite(site);

  // Strona prywatna: linki z zaproszeniem / resetem hasła, a bez zalogowania tylko ekran logowania.
  const invite = location.pathname.match(/^\/zaproszenie\/([\w-]+)\/?$/);
  if (invite) return showInviteGate(invite[1]);
  const reset = location.pathname.match(/^\/reset-hasla\/([\w-]+)\/?$/);
  if (reset) return showResetGate(reset[1]);
  if (!store.user) return showLoginGate();

  renderTopbar();
  initNowPlaying();
  initGlobalUI();
  initRouter();

  on('user', renderTopbar);
  on('need-login', (message) => openAuth('login', message));
  document.addEventListener('route', markActive);

  await render();
}

boot().catch((err) => {
  console.error(err);
  document.getElementById('view').innerHTML = `<div class="empty"><h3>Nie udało się uruchomić strony</h3><p class="muted">${esc(err.message)}</p></div>`;
});
