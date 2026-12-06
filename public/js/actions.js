import { api } from './api.js';
import { store, setPlaylists, requireLogin, isAdmin } from './store.js';
import { player } from './player.js';
import { navigate } from './router.js';
import { esc, openModal, openMenu, toast, toastError, mosaicHTML, tracksLabel } from './ui.js';
import { icon } from './icons.js';
import { openLyrics } from './nowplaying.js';

export async function playAlbum(albumId) {
  try {
    const { album, tracks } = await api(`/albums/${albumId}`);
    if (!tracks.length) return toast('To wydanie nie ma jeszcze utworów');
    player.playContext(tracks, 0, { name: album.title, url: `/album/${album.id}` });
  } catch (err) {
    toastError(err);
  }
}

const albumCache = new Map();
async function albumData(albumId) {
  if (!albumCache.has(albumId)) {
    const promise = api(`/albums/${albumId}`);
    albumCache.set(albumId, promise);
    setTimeout(() => albumCache.delete(albumId), 30_000);
    promise.catch(() => albumCache.delete(albumId));
  }
  return albumCache.get(albumId);
}

/** Włącza wydanie od wskazanego utworu (np. z wyszukiwarki). */
export async function playAlbumAt(albumId, trackId) {
  try {
    const { album, tracks } = await albumData(albumId);
    const index = Math.max(0, tracks.findIndex((t) => t.id === trackId));
    if (tracks.length) player.playContext(tracks, index, { name: album.title, url: `/album/${album.id}` });
  } catch (err) {
    toastError(err);
  }
}

export async function shuffleAlbum(albumId) {
  try {
    const { album, tracks } = await albumData(albumId);
    if (!tracks.length) return;
    if (!player.shuffle) player.toggleShuffle();
    player.playContext(tracks, Math.floor(Math.random() * tracks.length), { name: album.title, url: `/album/${album.id}` });
  } catch (err) {
    toastError(err);
  }
}

export async function queueAlbum(albumId) {
  try {
    const { tracks } = await albumData(albumId);
    tracks.forEach((t) => player.addToQueue(t));
    toast(tracks.length === 1 ? 'Dodano do kolejki' : `Dodano ${tracksLabel(tracks.length)} do kolejki`);
  } catch (err) {
    toastError(err);
  }
}

export async function albumToPlaylist(albumId) {
  try {
    const { tracks } = await albumData(albumId);
    if (tracks[0]) addToPlaylistDialog(tracks[0]);
  } catch (err) {
    toastError(err);
  }
}

export async function createPlaylist({ trackId, open = true } = {}) {
  if (!requireLogin('Zaloguj się, aby tworzyć playlisty.')) return;
  try {
    const name = `Moja playlista nr ${store.playlists.length + 1}`;
    const res = await api('/me/playlists', { method: 'POST', body: { name, trackId } });
    setPlaylists(res.playlists);
    toast(trackId ? `Utworzono „${res.name}” i dodano utwór` : `Utworzono „${res.name}”`);
    if (open) navigate(`/playlista/${res.id}`);
  } catch (err) {
    toastError(err);
  }
}

export async function addToPlaylist(playlistId, track) {
  try {
    const res = await api(`/me/playlists/${playlistId}/tracks`, { method: 'POST', body: { trackId: track.id } });
    setPlaylists(res.playlists);
    const pl = store.playlists.find((p) => p.id === playlistId);
    toast(`Dodano do „${pl?.name ?? 'playlisty'}”`);
  } catch (err) {
    toastError(err);
  }
}

export function addToPlaylistDialog(track) {
  if (!requireLogin('Zaloguj się, aby dodawać utwory do playlist.')) return;
  const modal = openModal({
    title: 'Dodaj do playlisty',
    body: `<div class="pick-list">
      <button class="pick-item" data-new>
        <span class="pick-cover pick-new">${icon('plus', 22)}</span>
        <span class="pick-text"><strong>Nowa playlista</strong></span>
      </button>
      ${store.playlists.map((p) => `
        <button class="pick-item" data-id="${p.id}">
          <span class="pick-cover">${mosaicHTML(p.covers, p.id)}</span>
          <span class="pick-text"><strong>${esc(p.name)}</strong><small class="muted">${tracksLabel(p.trackCount)}</small></span>
        </button>`).join('')}
    </div>`,
  });
  modal.body.addEventListener('click', (e) => {
    const btn = e.target.closest('.pick-item');
    if (!btn) return;
    modal.close();
    if (btn.hasAttribute('data-new')) createPlaylist({ trackId: track.id, open: false });
    else addToPlaylist(Number(btn.dataset.id), track);
  });
}

/** Menu "⋯" przy utworze. extra: { playlistId, onRemove } */
export function trackMenu(at, track, extra = {}) {
  openMenu(at, [
    { label: 'Odtwórz jako następny', icon: 'listStart', onClick: () => { player.playNext(track); toast('Zagra jako następny'); } },
    { label: 'Dodaj do kolejki', icon: 'queue', onClick: () => { player.addToQueue(track); toast('Dodano do kolejki'); } },
    { label: 'Dodaj do playlisty', icon: 'listPlus', onClick: () => addToPlaylistDialog(track) },
    extra.onRemove ? { label: 'Usuń z tej playlisty', icon: 'trash', onClick: extra.onRemove } : null,
    'sep',
    track.hasLyrics ? { label: 'Pokaż tekst', icon: 'mic', onClick: () => openLyrics(track) } : null,
    { label: 'Przejdź do wydania', icon: 'album', onClick: () => navigate(`/album/${track.albumId}`) },
    isAdmin() ? { label: 'Edytuj (admin)', icon: 'edit', onClick: () => navigate(`/admin/wydania/${track.albumId}`) } : null,
  ]);
}
