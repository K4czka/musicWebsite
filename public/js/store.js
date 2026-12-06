import { api } from './api.js';

// Wspólny stan aplikacji + proste zdarzenia.
export const store = {
  site: { name: '', image: null, accent: '#9b7bff' },
  user: null,
  likedIds: new Set(),
  playlists: [],
};

const bus = new EventTarget();
export function on(event, fn) {
  const handler = (e) => fn(e.detail);
  bus.addEventListener(event, handler);
  return () => bus.removeEventListener(event, handler);
}
export function emit(event, detail) {
  bus.dispatchEvent(new CustomEvent(event, { detail }));
}

export const isAdmin = () => store.user?.role === 'admin';

export function setMe(data) {
  store.user = data.user;
  store.likedIds = new Set(data.likedIds ?? []);
  store.playlists = data.playlists ?? [];
  emit('user');
  emit('likes');
  emit('playlists');
}

export async function loadMe() {
  setMe(await api('/auth/me'));
}

export function setPlaylists(playlists) {
  store.playlists = playlists;
  emit('playlists');
}

export async function refreshPlaylists() {
  if (!store.user) return;
  setPlaylists(await api('/me/playlists'));
}

export function requireLogin(message) {
  if (store.user) return true;
  emit('need-login', message);
  return false;
}

export async function toggleLike(trackId) {
  if (!requireLogin('Zaloguj się, aby zapisywać ulubione utwory.')) return null;
  const liked = store.likedIds.has(trackId);
  // Optymistyczna zmiana, cofnięta w razie błędu.
  if (liked) store.likedIds.delete(trackId);
  else store.likedIds.add(trackId);
  emit('likes', { trackId });
  try {
    await api(`/me/likes/${trackId}`, { method: liked ? 'DELETE' : 'PUT' });
    return !liked;
  } catch (err) {
    if (liked) store.likedIds.add(trackId);
    else store.likedIds.delete(trackId);
    emit('likes', { trackId });
    throw err;
  }
}
