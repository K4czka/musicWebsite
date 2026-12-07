import { api } from './api.js';
import { toast } from './ui.js';

const STORAGE_KEY = 'player:v1';

function shuffled(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Odtwarzacz z kontekstem (album / playlista / lista), ręczną kolejką ("Dodaj do kolejki"),
 * trybem losowym i powtarzaniem. Zdarzenia: 'track', 'state', 'time', 'queue'.
 */
class Player extends EventTarget {
  constructor() {
    super();
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.context = { tracks: [], name: '', url: '' };
    this.order = []; // indeksy context.tracks w kolejności odtwarzania
    this.pos = -1; // pozycja w this.order
    this.manual = []; // ręcznie dodane do kolejki
    this.current = null;
    this.shuffle = false;
    this.repeat = 'off'; // 'off' | 'all' | 'one'
    this.volume = 0.8;
    this.muted = false;
    this.listened = 0;
    this.lastTime = 0;
    this.reported = false;
    this.restoring = false;

    this.restore();
    this.bindAudio();
    this.bindMediaSession();
    window.addEventListener('pagehide', () => this.save());
    setInterval(() => this.save(), 5000);
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  get playing() {
    return !this.audio.paused && !this.audio.ended;
  }

  get duration() {
    const d = this.audio.duration;
    return Number.isFinite(d) && d > 0 ? d : this.current?.duration || 0;
  }

  get currentTime() {
    return this.audio.currentTime || 0;
  }

  // ---------- Sterowanie ----------

  playContext(tracks, startIndex = 0, meta = {}) {
    if (!tracks.length) return;
    this.context = { tracks: tracks.slice(), name: meta.name || '', url: meta.url || '' };
    this.buildOrder(startIndex);
    this.load(this.context.tracks[this.order[this.pos]], true);
    this.emit('queue');
  }

  isContext(url) {
    return Boolean(url) && this.context.url === url && Boolean(this.current);
  }

  buildOrder(startIndex) {
    const all = this.context.tracks.map((_, i) => i);
    if (this.shuffle) {
      const rest = shuffled(all.filter((i) => i !== startIndex));
      this.order = [startIndex, ...rest];
      this.pos = 0;
    } else {
      this.order = all;
      this.pos = startIndex;
    }
  }

  toggle() {
    if (!this.current) return;
    if (this.audio.paused) this.play();
    else this.audio.pause();
  }

  play() {
    this.audio.play().catch((err) => {
      if (err.name !== 'AbortError') console.warn(err);
    });
  }

  pause() {
    this.audio.pause();
  }

  next(auto = false) {
    if (auto && this.repeat === 'one') {
      this.audio.currentTime = 0;
      this.resetListen();
      this.play();
      return;
    }
    if (this.manual.length) {
      this.load(this.manual.shift(), true);
      this.emit('queue');
      return;
    }
    if (this.pos + 1 < this.order.length) {
      this.pos++;
    } else if (this.repeat === 'all' && this.order.length) {
      if (this.shuffle) this.order = shuffled(this.order);
      this.pos = 0;
    } else {
      // Koniec kolejki.
      this.audio.pause();
      if (auto) this.audio.currentTime = 0;
      this.emit('state');
      return;
    }
    this.load(this.context.tracks[this.order[this.pos]], true);
    this.emit('queue');
  }

  prev() {
    if (this.audio.currentTime > 3 || !this.order.length) {
      this.audio.currentTime = 0;
      return;
    }
    if (this.pos > 0) this.pos--;
    else if (this.repeat === 'all') this.pos = this.order.length - 1;
    else {
      this.audio.currentTime = 0;
      return;
    }
    this.load(this.context.tracks[this.order[this.pos]], true);
    this.emit('queue');
  }

  seek(seconds) {
    if (!this.current) return;
    this.audio.currentTime = Math.max(0, Math.min(seconds, this.duration || seconds));
    this.lastTime = this.audio.currentTime;
  }

  setVolume(v) {
    this.volume = Math.min(1, Math.max(0, v));
    this.muted = this.volume === 0 ? this.muted : false;
    this.applyVolume();
  }

  toggleMute() {
    this.muted = !this.muted;
    if (!this.muted && this.volume === 0) this.volume = 0.5;
    this.applyVolume();
  }

  applyVolume() {
    // Krzywa kwadratowa brzmi naturalniej niż liniowa.
    this.audio.volume = this.muted ? 0 : this.volume ** 2;
    this.emit('state');
    this.save();
  }

  toggleShuffle() {
    this.shuffle = !this.shuffle;
    if (this.order.length) {
      const currentIndex = this.order[this.pos] ?? 0;
      this.buildOrder(currentIndex);
    }
    this.emit('state');
    this.emit('queue');
    this.save();
  }

  cycleRepeat() {
    this.repeat = { off: 'all', all: 'one', one: 'off' }[this.repeat];
    this.emit('state');
    this.save();
  }

  addToQueue(track) {
    if (!this.current) {
      this.playContext([track], 0, { name: track.title });
      return;
    }
    this.manual.push(track);
    this.emit('queue');
  }

  playNext(track) {
    if (!this.current) {
      this.playContext([track], 0, { name: track.title });
      return;
    }
    this.manual.unshift(track);
    this.emit('queue');
  }

  removeFromManual(index) {
    this.manual.splice(index, 1);
    this.emit('queue');
  }

  jumpToManual(index) {
    const [track] = this.manual.splice(index, 1);
    if (track) this.load(track, true);
    this.emit('queue');
  }

  jumpToUpcoming(offset) {
    // offset: 1 = następny utwór z kontekstu
    const target = this.pos + offset;
    if (target < 0 || target >= this.order.length) return;
    this.pos = target;
    this.load(this.context.tracks[this.order[this.pos]], true);
    this.emit('queue');
  }

  upcoming(limit = 50) {
    return this.order.slice(this.pos + 1, this.pos + 1 + limit).map((i) => this.context.tracks[i]);
  }

  // Aktualizacja danych utworu (np. liczba odtworzeń) we wszystkich miejscach kolejki.
  patchTrack(id, data) {
    for (const list of [this.context.tracks, this.manual]) {
      for (const t of list) if (t.id === id) Object.assign(t, data);
    }
    if (this.current?.id === id) Object.assign(this.current, data);
  }

  /**
   * Nowe dane wydania (okładka, naklejka winyla, tytuł) dla wszystkich jego utworów w kolejce.
   * Bez tego odtwarzacz pokazywałby stare grafiki aż do włączenia innej płyty
   * (kolejka jest też zapamiętywana między wizytami).
   */
  patchAlbum(albumId, data) {
    const lists = [this.context.tracks, this.manual, this.current ? [this.current] : []];
    let changed = false;
    for (const list of lists) {
      for (const t of list) {
        if (t.albumId !== albumId) continue;
        if (Object.keys(data).some((k) => t[k] !== data[k])) changed = true;
        Object.assign(t, data);
      }
    }
    if (!changed) return;
    this.save();
    if (this.current?.albumId === albumId) this.emit('trackinfo');
  }

  // ---------- Ładowanie i zdarzenia audio ----------

  load(track, autoplay) {
    this.current = track;
    this.audio.src = `/api/tracks/${track.id}/stream`;
    this.resetListen();
    if (autoplay) this.play();
    this.updateMediaSession();
    this.emit('track', track);
    this.emit('state');
  }

  resetListen() {
    this.listened = 0;
    this.lastTime = 0;
    this.reported = false;
  }

  bindAudio() {
    const a = this.audio;
    a.addEventListener('play', () => this.emit('state'));
    a.addEventListener('pause', () => this.emit('state'));
    a.addEventListener('ended', () => this.next(true));
    a.addEventListener('loadedmetadata', () => this.emit('time'));
    a.addEventListener('timeupdate', () => {
      const t = a.currentTime;
      const delta = t - this.lastTime;
      if (delta > 0 && delta < 1.5) this.listened += delta;
      this.lastTime = t;
      this.maybeReportPlay();
      this.emit('time');
    });
    a.addEventListener('error', () => {
      if (!this.current || this.restoring) return;
      toast('Nie udało się odtworzyć utworu', 'error');
      this.emit('state');
    });
  }

  // Odtworzenie liczy się po 30 s słuchania (lub 80% krótszego utworu).
  maybeReportPlay() {
    if (this.reported || !this.current) return;
    const threshold = Math.min(30, (this.duration || 30) * 0.8);
    if (this.listened < threshold) return;
    this.reported = true;
    const track = this.current;
    api(`/tracks/${track.id}/play`, { method: 'POST' })
      .then((res) => {
        if (res?.counted && typeof res.plays === 'number') {
          this.patchTrack(track.id, { plays: res.plays });
          this.emit('played', { id: track.id, plays: res.plays });
        }
      })
      .catch(() => {});
  }

  bindMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (action, fn) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        /* nieobsługiwana akcja */
      }
    };
    set('play', () => this.play());
    set('pause', () => this.pause());
    set('previoustrack', () => this.prev());
    set('nexttrack', () => this.next());
    set('seekto', (d) => this.seek(d.seekTime));
  }

  updateMediaSession() {
    if (!('mediaSession' in navigator) || !this.current) return;
    const t = this.current;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title,
      artist: document.body.dataset.artist || '',
      album: t.albumTitle || '',
      artwork: t.cover ? [{ src: new URL(t.cover, location.href).href, sizes: '400x400' }] : [],
    });
  }

  // ---------- Zapamiętywanie stanu między wizytami ----------

  save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        volume: this.volume,
        muted: this.muted,
        shuffle: this.shuffle,
        repeat: this.repeat,
        context: this.context,
        order: this.order,
        pos: this.pos,
        manual: this.manual,
        current: this.current,
        time: this.audio.currentTime || 0,
      }));
    } catch {
      /* brak miejsca / tryb prywatny */
    }
  }

  restore() {
    let s;
    try {
      s = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    } catch {
      s = null;
    }
    if (!s) {
      this.applyVolume();
      return;
    }
    this.volume = typeof s.volume === 'number' ? s.volume : 0.8;
    this.muted = Boolean(s.muted);
    this.shuffle = Boolean(s.shuffle);
    this.repeat = ['off', 'all', 'one'].includes(s.repeat) ? s.repeat : 'off';
    this.audio.volume = this.muted ? 0 : this.volume ** 2;
    if (s.current && s.context?.tracks?.length) {
      this.context = s.context;
      this.order = Array.isArray(s.order) ? s.order : [];
      this.pos = Number.isInteger(s.pos) ? s.pos : 0;
      this.manual = Array.isArray(s.manual) ? s.manual : [];
      this.current = s.current;
      this.restoring = true;
      this.audio.src = `/api/tracks/${s.current.id}/stream`;
      this.audio.preload = 'metadata';
      const time = Number(s.time) || 0;
      const onMeta = () => {
        this.audio.removeEventListener('error', onError);
        this.audio.currentTime = Math.min(time, this.audio.duration || time);
        this.lastTime = this.audio.currentTime;
        this.restoring = false;
        this.audio.preload = 'auto';
      };
      const onError = () => {
        this.audio.removeEventListener('loadedmetadata', onMeta);
        // Utwór mógł zostać usunięty lub ukryty — zaczynamy od zera.
        this.restoring = false;
        this.current = null;
        this.context = { tracks: [], name: '', url: '' };
        this.order = [];
        this.manual = [];
        this.audio.removeAttribute('src');
        this.emit('track', null);
        this.emit('queue');
      };
      this.audio.addEventListener('loadedmetadata', onMeta, { once: true });
      this.audio.addEventListener('error', onError, { once: true });
      this.updateMediaSession();
    }
  }
}

export const player = new Player();
