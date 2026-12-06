import { store, emit } from './store.js';

// Kolor akcentu + nazwa artysty w całym interfejsie.
export function applySite(site) {
  store.site = site;
  const root = document.documentElement;
  const accent = /^#[0-9a-f]{6}$/i.test(site.accent || '') ? site.accent : '#9b7bff';
  root.style.setProperty('--accent', accent);
  const r = parseInt(accent.slice(1, 3), 16);
  const g = parseInt(accent.slice(3, 5), 16);
  const b = parseInt(accent.slice(5, 7), 16);
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  root.style.setProperty('--accent-contrast', lum > 0.55 ? '#0b0b0f' : '#ffffff');
  root.style.setProperty('--accent-rgb', `${r}, ${g}, ${b}`);
  document.body.dataset.artist = site.name;
  document.title = site.name;
  emit('site');
}
