import { api } from '../api.js';
import { store, on, setPlaylists } from '../store.js';
import { navigate } from '../router.js';
import { icon } from '../icons.js';
import {
  esc, fmtTotal, tracksLabel, mosaicHTML, emptyState, openMenu, promptDialog, confirmDialog, toast, toastError,
} from '../ui.js';
import { renderTrackList, playButtonHTML, bindPlayButton } from '../components.js';
import { createPlaylist } from '../actions.js';
import { openAuth } from '../authui.js';

function loginRequired(view, text) {
  view.innerHTML = `<div class="page">${emptyState({
    iconName: 'user',
    title: 'Zaloguj się',
    text,
    action: '<div class="row-gap"><button class="btn btn-primary" data-login>Zaloguj się</button><button class="btn btn-ghost" data-register>Załóż konto</button></div>',
  })}</div>`;
  view.querySelector('[data-login]').onclick = () => openAuth('login');
  view.querySelector('[data-register]').onclick = () => openAuth('register');
}

const totalDuration = (tracks) => tracks.reduce((sum, t) => sum + (t.duration || 0), 0);

// ---------- Ulubione ----------

export async function likesView({ view }) {
  if (!store.user) return loginRequired(view, 'Zaloguj się, aby zobaczyć swoje ulubione utwory.');
  let tracks = await api('/me/likes');
  const url = '/ulubione';

  view.innerHTML = `
    <div class="page">
      <section class="release-head">
        <div class="record-art record-art-lg"><div class="record-sleeve"><div class="cover likes-cover">${icon('heartFilled', 64)}</div></div></div>
        <div class="release-info">
          <p class="eyebrow">Playlista · ${esc(store.user.username)}</p>
          <h1 class="release-title">Ulubione utwory</h1>
          <p class="release-meta likes-count"></p>
          <div class="actions-bar">${playButtonHTML(url)}</div>
        </div>
      </section>
      <div class="likes-list"></div>
    </div>`;

  const renderList = () => {
    view.querySelector('.likes-count').textContent = tracksLabel(tracks.length);
    const old = view.querySelector('.likes-list');
    const fresh = document.createElement('div');
    fresh.className = 'likes-list';
    old.replaceWith(fresh);
    if (!tracks.length) {
      fresh.innerHTML = emptyState({ iconName: 'heart', title: 'Nie masz jeszcze ulubionych', text: 'Kliknij serduszko przy utworze, aby go tu zapisać.' });
      return;
    }
    renderTrackList(fresh, tracks, { context: { name: 'Ulubione utwory', url } });
  };
  renderList();
  bindPlayButton(view, url, () => tracks, 'Ulubione utwory');

  // Po odznaczeniu serduszka utwór znika z listy.
  return on('likes', () => {
    const before = tracks.length;
    tracks = tracks.filter((t) => store.likedIds.has(t.id));
    if (tracks.length !== before) renderList();
  });
}

// ---------- Playlista ----------

export async function playlistView({ view, params }) {
  if (!store.user) return loginRequired(view, 'Zaloguj się, aby zobaczyć swoje playlisty.');
  const data = await api(`/me/playlists/${encodeURIComponent(params.id)}`);
  const { playlist } = data;
  let { tracks } = data;
  const url = `/playlista/${playlist.id}`;

  view.innerHTML = `
    <div class="page">
      <section class="release-head">
        <div class="record-art record-art-lg"><div class="record-sleeve">${mosaicHTML(playlist.covers, playlist.id)}</div></div>
        <div class="release-info">
          <p class="eyebrow">Playlista · ${esc(playlist.owner)}</p>
          <h1 class="release-title pl-name">${esc(playlist.name)}</h1>
          <p class="release-meta pl-meta"></p>
          <div class="actions-bar">
            ${playButtonHTML(url)}
            <button class="icon-btn icon-btn-lg" data-pl-menu aria-label="Opcje playlisty">${icon('more', 26)}</button>
          </div>
        </div>
      </section>
      <div class="pl-list"></div>
    </div>`;

  const renderList = () => {
    view.querySelector('.pl-meta').textContent =
      tracks.length ? `${tracksLabel(tracks.length)}, ${fmtTotal(totalDuration(tracks))}` : tracksLabel(0);
    const old = view.querySelector('.pl-list');
    const fresh = document.createElement('div');
    fresh.className = 'pl-list';
    old.replaceWith(fresh);
    if (!tracks.length) {
      fresh.innerHTML = emptyState({
        iconName: 'listPlus',
        title: 'Ta playlista jest pusta',
        text: 'Dodawaj utwory przez menu ⋯ przy utworze → „Dodaj do playlisty”.',
        action: '<a class="btn btn-ghost" href="/">Przeglądaj dyskografię</a>',
      });
      return;
    }
    renderTrackList(fresh, tracks, {
      context: { name: playlist.name, url },
      onRemove: async (track) => {
        try {
          const res = await api(`/me/playlists/${playlist.id}/tracks/${track.entryId}`, { method: 'DELETE' });
          setPlaylists(res.playlists);
          tracks = tracks.filter((t) => t.entryId !== track.entryId);
          renderList();
          toast('Usunięto z playlisty');
        } catch (err) {
          toastError(err);
        }
      },
    });
  };
  renderList();
  bindPlayButton(view, url, () => tracks, playlist.name);

  const menuBtn = view.querySelector('[data-pl-menu]');
  menuBtn.addEventListener('click', () => openMenu(menuBtn, [
    {
      label: 'Zmień nazwę',
      icon: 'edit',
      onClick: async () => {
        const name = await promptDialog({ title: 'Zmień nazwę playlisty', label: 'Nazwa', value: playlist.name });
        if (!name) return;
        try {
          const res = await api(`/me/playlists/${playlist.id}`, { method: 'PATCH', body: { name } });
          playlist.name = name;
          view.querySelector('.pl-name').textContent = name;
          setPlaylists(res.playlists);
        } catch (err) {
          toastError(err);
        }
      },
    },
    {
      label: 'Usuń playlistę',
      icon: 'trash',
      danger: true,
      onClick: async () => {
        const ok = await confirmDialog({ title: 'Usunąć playlistę?', text: `Playlista „${playlist.name}” zostanie trwale usunięta.` });
        if (!ok) return;
        try {
          const res = await api(`/me/playlists/${playlist.id}`, { method: 'DELETE' });
          setPlaylists(res.playlists);
          toast('Playlista usunięta');
          navigate('/biblioteka', { replace: true });
        } catch (err) {
          toastError(err);
        }
      },
    },
  ]));
}

// ---------- Biblioteka (głównie na telefonie) ----------

export async function libraryView({ view }) {
  if (!store.user) return loginRequired(view, 'Zaloguj się, aby mieć dostęp do ulubionych i swoich playlist.');
  const render = () => {
    view.innerHTML = `
      <div class="page">
        <header class="page-head page-head-row">
          <div>
            <p class="eyebrow">${esc(store.user.username)}</p>
            <h1 class="page-title">Biblioteka</h1>
          </div>
          <button class="btn btn-ghost" data-new>${icon('plus', 16)} Nowa playlista</button>
        </header>
        <div class="shelf">
          <a class="record" href="/ulubione">
            <div class="record-art"><div class="record-sleeve"><div class="cover likes-cover">${icon('heartFilled', 44)}</div></div></div>
            <div class="record-title">Ulubione utwory</div>
            <div class="record-sub">${tracksLabel(store.likedIds.size)}</div>
          </a>
          ${store.playlists.map((p) => `
            <a class="record" href="/playlista/${p.id}">
              <div class="record-art"><div class="record-sleeve">${mosaicHTML(p.covers, p.id)}</div></div>
              <div class="record-title">${esc(p.name)}</div>
              <div class="record-sub">Playlista · ${tracksLabel(p.trackCount)}</div>
            </a>`).join('')}
        </div>
      </div>`;
    view.querySelector('[data-new]').onclick = () => createPlaylist();
  };
  render();
  const off1 = on('playlists', render);
  const off2 = on('likes', render);
  return () => {
    off1();
    off2();
  };
}
