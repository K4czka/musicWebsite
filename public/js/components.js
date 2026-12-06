import { store, on, toggleLike } from './store.js';
import { player } from './player.js';
import { icon } from './icons.js';
import { esc, fmtTime, fmtNum, plural, coverHTML, yearOf, TYPE_LABEL, toastError } from './ui.js';
import { trackMenu, playAlbum } from './actions.js';

// ---------- Winyl ----------

/** Naklejka na płycie: PNG wydania → domyślny PNG z ustawień → okładka → pusta naklejka. */
export const labelFor = (item) => item?.vinyl || store.site.vinyl || item?.cover || null;

/**
 * Płyta winylowa z naklejką. Rowki i naklejka obracają się, odblask stoi w miejscu.
 * spin: 'always' | 'playing' | false — kiedy płyta ma się kręcić.
 */
export function vinylHTML(label, { spin = false, cls = '', trackId = '', albumId = '' } = {}) {
  const spinCls = spin === 'always' ? 'spin-always' : spin === 'playing' ? 'spin-playing' : '';
  return `<div class="vinyl ${spinCls} ${cls}" ${trackId ? `data-vinyl-track="${trackId}"` : ''} ${albumId ? `data-vinyl-album="${albumId}"` : ''} aria-hidden="true">
    <div class="vinyl-disc">
      <div class="vinyl-label">${label ? `<img src="${esc(label)}" alt="" draggable="false">` : '<span class="vinyl-label-blank"></span>'}</div>
    </div>
    <div class="vinyl-sheen"></div>
    <div class="vinyl-hole"></div>
  </div>`;
}

// ---------- Serduszko ----------

export function likeButtonHTML(trackId, size = 18) {
  const liked = store.likedIds.has(trackId);
  return `<button class="icon-btn like-btn ${liked ? 'liked' : ''}" data-like="${trackId}"
    aria-label="${liked ? 'Usuń z ulubionych' : 'Dodaj do ulubionych'}" aria-pressed="${liked}">
    ${icon(liked ? 'heartFilled' : 'heart', size)}</button>`;
}

function syncLikeButtons() {
  document.querySelectorAll('[data-like]').forEach((btn) => {
    const id = Number(btn.dataset.like);
    const liked = store.likedIds.has(id);
    if (btn.classList.contains('liked') === liked) return;
    btn.classList.toggle('liked', liked);
    btn.setAttribute('aria-pressed', String(liked));
    btn.setAttribute('aria-label', liked ? 'Usuń z ulubionych' : 'Dodaj do ulubionych');
    const size = btn.querySelector('svg')?.getAttribute('width') || 18;
    btn.innerHTML = icon(liked ? 'heartFilled' : 'heart', Number(size));
  });
}

// ---------- Podświetlanie odtwarzanego utworu / kręcące się płyty ----------

function syncPlaying() {
  const id = player.current?.id;
  const albumId = player.current?.albumId;
  document.querySelectorAll('.track-row').forEach((row) => {
    row.classList.toggle('is-current', Number(row.dataset.id) === id);
  });
  // Płyty z data-vinyl-album kręcą się, gdy gra utwór z tego wydania.
  document.querySelectorAll('[data-vinyl-album]').forEach((v) => {
    v.classList.toggle('is-active', Number(v.dataset.vinylAlbum) === albumId);
  });
  document.body.classList.toggle('is-playing', player.playing);
  document.querySelectorAll('[data-play-context]').forEach((btn) => {
    const active = player.isContext(btn.dataset.playContext) && player.playing;
    btn.innerHTML = icon(active ? 'pause' : 'play', Number(btn.dataset.size || 24));
    btn.setAttribute('aria-label', active ? 'Wstrzymaj' : 'Odtwórz');
  });
  document.querySelectorAll('[data-play-album]').forEach((btn) => {
    const active = player.isContext(`/album/${btn.dataset.playAlbum}`) && player.playing;
    btn.innerHTML = icon(active ? 'pause' : 'play', 20);
  });
}

export function initGlobalUI() {
  on('likes', syncLikeButtons);
  player.addEventListener('track', syncPlaying);
  player.addEventListener('state', syncPlaying);
  player.addEventListener('played', (e) => {
    document.querySelectorAll(`.track-row[data-id="${e.detail.id}"] .col-plays`).forEach((el) => {
      el.textContent = fmtNum(e.detail.plays);
    });
  });

  document.addEventListener('click', async (e) => {
    const likeBtn = e.target.closest('[data-like]');
    if (likeBtn) {
      e.preventDefault();
      try {
        await toggleLike(Number(likeBtn.dataset.like));
      } catch (err) {
        toastError(err);
      }
      return;
    }
    const albumBtn = e.target.closest('[data-play-album]');
    if (albumBtn) {
      e.preventDefault();
      const id = Number(albumBtn.dataset.playAlbum);
      if (player.isContext(`/album/${id}`)) player.toggle();
      else playAlbum(id);
    }
  });
}

export const refreshPlayingState = syncPlaying;

// ---------- Duży przycisk "Odtwórz" dla kontekstu ----------

export function playButtonHTML(contextUrl, { size = 26, cls = 'play-big' } = {}) {
  const active = player.isContext(contextUrl) && player.playing;
  return `<button class="${cls}" data-play-context="${esc(contextUrl)}" data-size="${size}" aria-label="${active ? 'Wstrzymaj' : 'Odtwórz'}">
    ${icon(active ? 'pause' : 'play', size)}</button>`;
}

export function bindPlayButton(root, contextUrl, getTracks, name) {
  const btn = root.querySelector(`[data-play-context="${CSS.escape(contextUrl)}"]`);
  btn?.addEventListener('click', () => {
    if (player.isContext(contextUrl)) return player.toggle();
    const tracks = getTracks();
    if (tracks.length) player.playContext(tracks, 0, { name, url: contextUrl });
  });
}

// ---------- Płyta w okładce (karta wydania) ----------

/** Okładka z płytą, która wysuwa się po najechaniu. */
export function recordArtHTML(album, { cls = '', playButton = true } = {}) {
  const active = player.current?.albumId === album.id ? 'is-active' : '';
  return `<div class="record-art ${cls}">
    ${vinylHTML(labelFor(album), { spin: 'playing', albumId: album.id, cls: `record-vinyl ${active}` })}
    <div class="record-sleeve">${coverHTML(album.cover, { seed: album.id, alt: album.title })}</div>
    ${playButton ? `<button class="record-play" data-play-album="${album.id}" aria-label="Odtwórz ${esc(album.title)}">${icon(player.isContext(`/album/${album.id}`) && player.playing ? 'pause' : 'play', 20)}</button>` : ''}
  </div>`;
}

export function albumCardHTML(album) {
  const sub = [yearOf(album.releaseDate), TYPE_LABEL[album.type]].filter(Boolean).join(' · ');
  return `<a class="record" href="/album/${album.id}">
    ${recordArtHTML(album)}
    <div class="record-title" title="${esc(album.title)}">${esc(album.title)}</div>
    <div class="record-sub">${esc(sub)}</div>
  </a>`;
}

// ---------- Lista utworów ----------

/**
 * opts: {
 *   context: { name, url }   — do kolejki odtwarzania
 *   showAlbum, showCover     — kolumny
 *   numbering: 'index' | 'track'
 *   onRemove(track)          — pozycja "Usuń z tej playlisty" w menu
 * }
 */
export function renderTrackList(container, tracks, opts = {}) {
  const { context = {}, showAlbum = true, showCover = true, numbering = 'index', showHeader = true } = opts;
  const currentId = player.current?.id;
  container.classList.add('tracklist');
  container.classList.toggle('no-album', !showAlbum);

  const header = showHeader
    ? `<div class="track-head">
        <span class="col-num">Nr</span>
        <span class="col-title">Tytuł</span>
        ${showAlbum ? '<span class="col-album">Wydanie</span>' : ''}
        <span class="col-plays">Odtworzenia</span>
        <span class="col-like"></span>
        <span class="col-time">Czas</span>
        <span class="col-more"></span>
      </div>`
    : '';

  container.innerHTML = header + tracks.map((t, i) => `
    <div class="track-row ${t.id === currentId ? 'is-current' : ''}" data-id="${t.id}" data-index="${i}" tabindex="0">
      <span class="col-num">
        <span class="num">${String(numbering === 'track' ? t.trackNumber : i + 1).padStart(2, '0')}</span>
        <span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>
        <button class="icon-btn row-play" data-row-play aria-label="Odtwórz ${esc(t.title)}">${icon('play', 16)}</button>
      </span>
      <span class="col-title">
        ${showCover ? coverHTML(t.cover, { seed: t.albumId, cls: 'cover-sm' }) : ''}
        <span class="title-text">
          <span class="track-title">${esc(t.title)}</span>
          ${showAlbum ? `<span class="track-sub">${esc(t.albumTitle)}</span>` : ''}
        </span>
      </span>
      ${showAlbum ? `<span class="col-album"><a href="/album/${t.albumId}">${esc(t.albumTitle)}</a></span>` : ''}
      <span class="col-plays">${fmtNum(t.plays)}</span>
      <span class="col-like">${likeButtonHTML(t.id, 17)}</span>
      <span class="col-time">${fmtTime(t.duration)}</span>
      <span class="col-more"><button class="icon-btn" data-row-more aria-label="Więcej opcji">${icon('more', 18)}</button></span>
    </div>`).join('');

  const playAt = (index) => {
    const t = tracks[index];
    if (player.current?.id === t.id && player.isContext(context.url)) return player.toggle();
    player.playContext(tracks, index, context);
  };

  const rowOf = (el) => el.closest('.track-row');

  container.addEventListener('click', (e) => {
    const row = rowOf(e.target);
    if (!row) return;
    const index = Number(row.dataset.index);
    if (e.target.closest('[data-row-more]')) {
      trackMenu(e.target.closest('[data-row-more]'), tracks[index], menuExtra(index));
      return;
    }
    if (e.target.closest('[data-like], a')) return;
    playAt(index);
  });

  container.addEventListener('contextmenu', (e) => {
    const row = rowOf(e.target);
    if (!row) return;
    e.preventDefault();
    const index = Number(row.dataset.index);
    trackMenu({ x: e.clientX, y: e.clientY }, tracks[index], menuExtra(index));
  });

  container.addEventListener('keydown', (e) => {
    const row = e.target.classList?.contains('track-row') ? e.target : null;
    if (!row || e.key !== 'Enter') return;
    playAt(Number(row.dataset.index));
  });

  function menuExtra(index) {
    return opts.onRemove ? { onRemove: () => opts.onRemove(tracks[index]) } : {};
  }
}

// ---------- Karta wydania w dyskografii (portfolio) ----------

/**
 * Okładka, która po najechaniu (na telefonie: po dotknięciu) obraca się na "tył płyty"
 * z dokładną datą, opisem i przyciskami. Winyl wysuwa się tylko, gdy gra to wydanie.
 */
export function releaseCardHTML(album) {
  const single = album.type === 'single';
  const playing = player.current?.albumId === album.id;
  const year = yearOf(album.releaseDate);
  return `<article class="release-card ${single ? 'is-single' : ''}" data-album="${album.id}">
    <div class="rc-art">
      ${vinylHTML(labelFor(album), { spin: 'playing', albumId: album.id, cls: `rc-vinyl ${playing ? 'is-active' : ''}` })}
      <div class="rc-flip">
        <div class="rc-flip-inner">
          <a class="rc-front" href="/album/${album.id}" aria-label="${esc(album.title)}">
            ${coverHTML(album.cover, { seed: album.id, alt: album.title })}
          </a>
          <div class="rc-back">
            <p class="eyebrow">${TYPE_LABEL[album.type]}</p>
            <h3 class="rc-back-title">${esc(album.title)}</h3>
            <p class="rc-date">${icon('calendar', 14)} ${esc(fmtDateLong(album.releaseDate))}</p>
            ${single ? `<p class="rc-facts">
              <span>${icon('clock', 14)} ${fmtTime(album.duration)}</span>
              <span>${icon('play', 12)} ${fmtNum(album.plays)} ${plural(album.plays, 'odtworzenie', 'odtworzenia', 'odtworzeń')}</span>
            </p>` : ''}
            ${album.description ? `<p class="rc-desc">${esc(album.description)}</p>` : '<p class="rc-desc rc-desc-empty"></p>'}
            <div class="rc-actions">
              <button type="button" class="btn btn-primary btn-small" data-rc="play">${icon('play', 14)} Odtwórz</button>
              ${single
                ? `${album.firstTrackId ? likeButtonHTML(album.firstTrackId, 18) : ''}
                   <button type="button" class="icon-btn" data-rc="queue" aria-label="Dodaj do kolejki" title="Dodaj do kolejki">${icon('queue', 18)}</button>
                   <button type="button" class="icon-btn" data-rc="playlist" aria-label="Dodaj do playlisty" title="Dodaj do playlisty">${icon('listPlus', 18)}</button>`
                : `<button type="button" class="icon-btn" data-rc="shuffle" aria-label="Odtwórz losowo" title="Losowo">${icon('shuffle', 18)}</button>
                   <button type="button" class="icon-btn" data-rc="queue" aria-label="Dodaj do kolejki" title="Dodaj do kolejki">${icon('queue', 18)}</button>`}
            </div>
            <div class="rc-foot">
              <a class="rc-open" href="/album/${album.id}">Otwórz ${single ? 'singiel' : 'wydanie'} ${icon('chevronRight', 14)}</a>
              <span class="rc-rpm">33⅓ RPM · STEREO</span>
            </div>
          </div>
        </div>
      </div>
    </div>
    <a class="rc-caption" href="/album/${album.id}">
      <span class="rc-title">${esc(album.title)}</span>
      <span class="rc-sub">${esc([TYPE_LABEL[album.type], year].filter(Boolean).join(' · '))}</span>
    </a>
  </article>`;
}

const fmtDateLong = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('pl-PL', { day: 'numeric', month: 'long', year: 'numeric' }) : '');

/** Obsługa kart: przyciski na tylnej stronie, obracanie dotykiem na telefonie. */
export function bindReleaseCards(root, { navigate, actions }) {
  const touch = () => window.matchMedia('(hover: none)').matches;
  root.addEventListener('click', (e) => {
    const card = e.target.closest('.release-card');
    if (!card) return;
    const id = Number(card.dataset.album);
    const action = e.target.closest('[data-rc]')?.dataset.rc;
    if (action) {
      e.preventDefault();
      if (action === 'play') {
        if (player.isContext(`/album/${id}`)) player.toggle();
        else actions.playAlbum(id);
      } else if (action === 'shuffle') actions.shuffleAlbum(id);
      else if (action === 'queue') actions.queueAlbum(id);
      else if (action === 'playlist') actions.albumToPlaylist(id);
      return;
    }
    if (e.target.closest('[data-like], .rc-open, .rc-caption')) return;
    // Telefon: dotknięcie okładki obraca kartę (drugie — wraca).
    if (touch() && e.target.closest('.rc-flip')) {
      e.preventDefault();
      const flipped = card.classList.toggle('flipped');
      if (flipped) root.querySelectorAll('.release-card.flipped').forEach((c) => c !== card && c.classList.remove('flipped'));
      return;
    }
    // Komputer: klik w tył okładki otwiera wydanie.
    if (e.target.closest('.rc-back')) navigate(`/album/${id}`);
  });
}
