import { api, uploadWithProgress } from '../api.js';
import { store, isAdmin } from '../store.js';
import { player } from '../player.js';
import { navigate } from '../router.js';
import { icon } from '../icons.js';
import {
  esc, fmtNum, fmtTime, fmtTotal, fmtDate, fmtDateTime, tracksLabel, TYPE_LABEL, coverHTML,
  emptyState, openModal, confirmDialog, promptDialog, openMenu, toast, toastError, h, coverPalette,
} from '../ui.js';
import { openAuth } from '../authui.js';
import { applySite } from '../site.js';
import { clearLyricsCache } from '../nowplaying.js';
import { vinylHTML } from '../components.js';

// ---------- Wspólne ----------

const TABS = [
  ['/admin', 'Statystyki', 'chart'],
  ['/admin/wydania', 'Wydania', 'disc'],
  ['/admin/uzytkownicy', 'Użytkownicy', 'user'],
  ['/admin/ustawienia', 'Ustawienia', 'settings'],
];

function guard(view) {
  if (isAdmin()) return true;
  view.innerHTML = `<div class="page">${emptyState({
    iconName: 'user',
    title: store.user ? 'Brak uprawnień' : 'Panel admina',
    text: store.user ? 'Ta część strony jest dostępna tylko dla administratora.' : 'Zaloguj się kontem administratora.',
    action: store.user ? '<a class="btn btn-ghost" href="/">Wróć na start</a>' : '<button class="btn btn-primary" data-login>Zaloguj się</button>',
  })}</div>`;
  view.querySelector('[data-login]')?.addEventListener('click', () => openAuth('login'));
  return false;
}

function shell(active, inner) {
  return `<div class="page admin">
    <div class="admin-head">
      <h1 class="page-title">Panel admina</h1>
      <nav class="admin-tabs">
        ${TABS.map(([href, label, ic]) => `<a href="${href}" class="admin-tab ${href === active ? 'active' : ''}">${icon(ic, 16)} ${label}</a>`).join('')}
      </nav>
    </div>
    ${inner}
  </div>`;
}

const STATUS = {
  draft: ['Szkic', 'badge-muted', 'eye'],
  scheduled: ['Zaplanowane', 'badge-warn', 'calendar'],
  published: ['Opublikowane', 'badge-ok', 'check'],
};
function statusBadge(album) {
  const [label, cls, ic] = STATUS[album.status];
  return `<span class="badge ${cls}">${icon(ic, 13)} ${label}</span>`;
}

function pctChange(now, prev) {
  if (!prev) return now ? null : 0;
  return Math.round(((now - prev) / prev) * 100);
}

// ---------- Statystyki ----------

// Kolory danych. Typy wydań: pierwsze trzy kategorie palety dataviz w odcieniach dla ciemnego tła
// (sprawdzone walidatorem na tle panelu #181818: wszystkie pary rozróżnialne, kontrast >= 3:1).
// Pojedyncze serie są w kolorze akcentu (białe), żeby niebieski zawsze znaczył "albumy".
const TYPE_COLOR = { album: '#3987e5', ep: '#d95926', single: '#199e70' };
const TYPE_ORDER = ['album', 'ep', 'single'];
const TYPE_PLURAL = { album: 'Albumy', ep: 'EP', single: 'Single' };
// Skala sekwencyjna (jeden odcień niebieskiego, od słabego do mocnego) dla mapy cieplnej.
const HEAT_STEPS = ['#0d366b', '#184f95', '#256abf', '#3987e5', '#6da7ec', '#b7d3f6'];
// Źródła odtworzeń: inne odcienie niż typy wydań (sprawdzone walidatorem na #181818).
const SOURCE_COLOR = { web: '#c98500', discord: '#9085e9' };
const SOURCE_LABEL = { web: 'Strona', discord: 'Discord' };
const TOP_VISIBLE = 5;
const DAYS_SHORT = ['Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'Sb', 'Nd'];
const DAYS_FULL = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];
const playsWord = (n) => (n === 1 ? 'odtworzenie' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'odtworzenia' : 'odtworzeń');

// Mała linia trendu w kafelku: szara linia, ostatni punkt wyróżniony.
function sparklineHTML(values) {
  if (values.length < 2) return '';
  const max = Math.max(...values, 1);
  const y = (v) => 30 - (v / max) * 27;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * 100).toFixed(2)},${y(v).toFixed(2)}`).join(' ');
  return `<div class="spark" aria-hidden="true">
    <svg viewBox="0 0 100 32" preserveAspectRatio="none"><polyline points="${pts}" vector-effect="non-scaling-stroke"/></svg>
    <span class="spark-dot" style="top:${((y(values[values.length - 1]) / 32) * 100).toFixed(1)}%"></span>
  </div>`;
}

function statTile(label, value, sub = '', spark = '') {
  return `<div class="stat-tile">
    <div class="stat-label">${esc(label)}</div>
    <div class="stat-value">${value}</div>
    ${sub ? `<div class="stat-sub">${sub}</div>` : ''}
    ${spark}
  </div>`;
}

// Zaokrąglona góra osi; połowa też jest liczbą całkowitą (odtworzenia nie mają ułamków).
function niceMax(v) {
  if (v <= 4) return 4;
  const pow = 10 ** Math.floor(Math.log10(v));
  for (const m of [2, 3, 4, 6, 8, 10]) if (m * pow >= v) return m * pow;
  return 10 * pow;
}

/**
 * Wykres kolumnowy jednej serii. points: [{ value, tip, label, future }]
 * future = przyszły dzień (pusta kolumna, przygaszona etykieta) — np. reszta okna premiery.
 */
function columnChartHTML(points, { ariaLabel, height = 220 }) {
  const max = niceMax(Math.max(...points.map((p) => p.value), 0));
  const ticks = [max, max / 2, 0];
  return `
    <div class="chart viz" role="img" aria-label="${esc(ariaLabel)}" style="height:${height}px">
      <div class="chart-y">${ticks.map((t) => `<span>${fmtNum(t)}</span>`).join('')}</div>
      <div class="chart-plot">
        <div class="chart-grid">${ticks.map(() => '<i></i>').join('')}</div>
        <div class="chart-bars">
          ${points.map((p) => `
            <div class="chart-col ${p.future ? 'future' : ''}" ${p.future ? '' : `tabindex="0" data-tip="${esc(p.tip)}"`}>
              ${p.future ? '' : `<div class="chart-bar" style="height:${(p.value / max) * 100}%"></div>`}
            </div>`).join('')}
        </div>
        <div class="chart-x">${points.map((p) => `<span class="${p.future ? 'future' : ''}">${esc(p.label ?? '')}</span>`).join('')}</div>
      </div>
    </div>
    <table class="sr-only"><caption>${esc(ariaLabel)}</caption>
      ${points.filter((p) => !p.future).map((p) => `<tr><td>${esc(p.tip)}</td></tr>`).join('')}
    </table>`;
}

/**
 * Poziome słupki (ranking). rows: [{ label, sub, cover, seed, value, tip, color }]
 * Pozycje powyżej TOP_VISIBLE są ukryte, dopóki karta nie zostanie rozwinięta.
 */
function barListHTML(rows, { emptyText, numbered = true }) {
  if (!rows.length) return `<p class="muted small">${esc(emptyText)}</p>`;
  const max = Math.max(...rows.map((r) => r.value), 1);
  return `<ol class="hbars viz">
    ${rows.map((r, i) => `
      <li class="hbar ${i >= TOP_VISIBLE ? 'is-extra' : ''}" tabindex="0" data-tip="${esc(r.tip)}">
        ${numbered ? `<span class="hbar-n">${i + 1}</span>` : ''}
        ${r.cover !== undefined ? coverHTML(r.cover, { seed: r.seed ?? 0, cls: 'cover-sm' }) : ''}
        <span class="hbar-main">
          <span class="hbar-text"><span class="hbar-label">${esc(r.label)}</span>${r.sub ? `<span class="hbar-sub">${esc(r.sub)}</span>` : ''}</span>
          <span class="hbar-track">
            <span class="hbar-fill" style="--w:${Math.max(0.005, r.value / max).toFixed(4)};${r.color ? `background:${r.color}` : ''}"></span>
            <span class="hbar-val">${fmtNum(r.value)}</span>
          </span>
        </span>
      </li>`).join('')}
  </ol>
  ${rows.length > TOP_VISIBLE ? `<button type="button" class="link-btn expand-btn" data-expand>Pokaż ${rows.length} ${icon('chevronDown', 14)}</button>` : ''}`;
}

function typeLegendHTML(types = TYPE_ORDER) {
  return `<div class="legend">${types.map((t) => `<span class="legend-item"><i style="background:${TYPE_COLOR[t]}"></i>${TYPE_PLURAL[t]}</span>`).join('')}</div>`;
}

// Udział typów wydań: wysoki pasek segmentowany (całość = 100%), udział w środku bloku.
function shareBarsHTML(byType) {
  const rows = [['Od początku', byType.allTime], ['Ostatnie 30 dni', byType.last30]];
  const usedTypes = TYPE_ORDER.filter((t) => rows.some(([, list]) => list.some((x) => x.type === t && x.n > 0)));
  const body = rows.map(([label, list]) => {
    const total = list.reduce((s, x) => s + x.n, 0);
    const parts = TYPE_ORDER.map((t) => ({ t, n: list.find((x) => x.type === t)?.n ?? 0 })).filter((p) => p.n > 0);
    return `<div class="share-row">
      <div class="share-head"><span>${label}</span><span class="muted small">${fmtNum(total)} ${playsWord(total)}</span></div>
      ${total ? `<div class="share-bar" role="img" aria-label="${esc(`${label}: ${parts.map((p) => `${TYPE_PLURAL[p.t]} ${Math.round((p.n / total) * 100)}%`).join(', ')}`)}">
        ${parts.map((p) => {
          const pct = (p.n / total) * 100;
          return `<span class="share-part" tabindex="0" style="flex:${p.n};background:${TYPE_COLOR[p.t]}"
            data-tip="${esc(`${TYPE_PLURAL[p.t]}: ${fmtNum(p.n)} ${playsWord(p.n)} (${Math.round(pct)}%)`)}">${pct >= 9 ? `${Math.round(pct)}%` : ''}</span>`;
        }).join('')}
      </div>` : '<p class="muted small">Brak odtworzeń.</p>'}
    </div>`;
  }).join('');
  const table = `<table class="sr-only"><caption>Udział typów wydań w odtworzeniach</caption>
    <tr><th>Okres</th>${TYPE_ORDER.map((t) => `<th>${TYPE_PLURAL[t]}</th>`).join('')}</tr>
    ${rows.map(([label, list]) => `<tr><td>${label}</td>${TYPE_ORDER.map((t) => `<td>${list.find((x) => x.type === t)?.n ?? 0}</td>`).join('')}</tr>`).join('')}
  </table>`;
  return `<div class="viz share">${body}</div>${typeLegendHTML(usedTypes)}${table}`;
}

// Skąd słuchają: strona vs bot Discord (ostatnie 30 dni), ten sam typ paska co udziały wydań.
function sourceBarHTML(sources) {
  const parts = ['web', 'discord'].map((k) => ({ k, n: sources.find((x) => x.source === k)?.n ?? 0 })).filter((p) => p.n > 0);
  const total = parts.reduce((s, p) => s + p.n, 0);
  if (!total) return '<p class="muted small">Brak odtworzeń w ostatnich 30 dniach.</p>';
  const discord = parts.find((p) => p.k === 'discord')?.n ?? 0;
  return `<div class="viz share">
      <div class="share-row">
        <div class="share-head"><span>Ostatnie 30 dni</span><span class="muted small">${fmtNum(total)} ${playsWord(total)}</span></div>
        <div class="share-bar" role="img" aria-label="${esc(parts.map((p) => `${SOURCE_LABEL[p.k]} ${Math.round((p.n / total) * 100)}%`).join(', '))}">
          ${parts.map((p) => {
            const pct = (p.n / total) * 100;
            return `<span class="share-part" tabindex="0" style="flex:${p.n};background:${SOURCE_COLOR[p.k]}"
              data-tip="${esc(`${SOURCE_LABEL[p.k]}: ${fmtNum(p.n)} ${playsWord(p.n)} (${Math.round(pct)}%)`)}">${pct >= 9 ? `${Math.round(pct)}%` : ''}</span>`;
          }).join('')}
        </div>
      </div>
    </div>
    <div class="legend">${parts.map((p) => `<span class="legend-item"><i style="background:${SOURCE_COLOR[p.k]}"></i>${SOURCE_LABEL[p.k]}</span>`).join('')}</div>
    ${discord ? '' : '<p class="muted small source-note">Bot Discord nie zagrał jeszcze nic w tym okresie.</p>'}
    <table class="sr-only"><caption>Źródła odtworzeń, ostatnie 30 dni</caption>
      ${parts.map((p) => `<tr><td>${SOURCE_LABEL[p.k]}</td><td>${p.n}</td></tr>`).join('')}
    </table>`;
}

// Mapa cieplna: dzień tygodnia × godzina (ostatnie 30 dni).
function heatmapHTML(cells) {
  const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
  cells.forEach((c) => {
    grid[(c.dow + 6) % 7][c.hour] = c.n; // SQLite: 0 = niedziela → przesuwamy na poniedziałek
  });
  const max = Math.max(1, ...grid.flat());
  const color = (v) => HEAT_STEPS[Math.min(HEAT_STEPS.length - 1, Math.floor((v / max) * HEAT_STEPS.length - 1e-9))];
  let best = { d: 0, h: 0, v: 0 };
  grid.forEach((row, d) => row.forEach((v, h) => {
    if (v > best.v) best = { d, h, v };
  }));
  return `
    ${best.v ? `<p class="heat-note">Najwięcej słuchają: <strong>${DAYS_FULL[best.d].toLowerCase()}, ${best.h}:00–${best.h + 1}:00</strong></p>` : ''}
    <div class="heat viz" role="img" aria-label="Odtworzenia według dnia tygodnia i godziny, ostatnie 30 dni">
      ${grid.map((row, d) => `
        <span class="heat-day">${DAYS_SHORT[d]}</span>
        ${row.map((v, h) => `<span class="heat-cell ${v ? '' : 'heat-zero'}" tabindex="${v ? 0 : -1}" ${v ? `style="background:${color(v)}"` : ''}
          data-tip="${esc(`${DAYS_FULL[d]}, ${h}:00–${h + 1}:00 · ${fmtNum(v)} ${playsWord(v)}`)}"></span>`).join('')}`).join('')}
      <span></span>
      ${Array.from({ length: 24 }, (_, h) => `<span class="heat-hour">${h % 3 === 0 ? h : ''}</span>`).join('')}
    </div>
    <div class="legend heat-legend">
      <span class="muted small">mniej</span>${HEAT_STEPS.map((c) => `<i style="background:${c}"></i>`).join('')}<span class="muted small">więcej (maks. ${fmtNum(max)} na godzinę)</span>
    </div>
    <table class="sr-only"><caption>Odtworzenia według dnia i godziny</caption>
      <tr><th>Dzień</th>${Array.from({ length: 24 }, (_, h) => `<th>${h}</th>`).join('')}</tr>
      ${grid.map((row, d) => `<tr><td>${DAYS_FULL[d]}</td>${row.map((v) => `<td>${v}</td>`).join('')}</tr>`).join('')}
    </table>`;
}

// Dymki z wartościami nad słupkami / komórkami (najechanie myszką lub fokus klawiatury).
function bindTips(root) {
  root.querySelectorAll('.viz').forEach((viz) => {
    const tip = document.createElement('div');
    tip.className = 'viz-tip';
    tip.hidden = true;
    viz.append(tip);
    const clear = () => viz.querySelectorAll('.is-hover').forEach((n) => n.classList.remove('is-hover'));
    const show = (el) => {
      tip.textContent = el.dataset.tip;
      tip.hidden = false;
      const vr = viz.getBoundingClientRect();
      const er = el.getBoundingClientRect();
      const mark = el.querySelector('.chart-bar, .hbar-fill');
      const top = mark ? mark.getBoundingClientRect().top : er.top;
      const half = tip.offsetWidth / 2;
      const x = er.left - vr.left + er.width / 2;
      tip.style.left = `${Math.min(Math.max(x, half + 4), vr.width - half - 4)}px`;
      tip.style.top = `${Math.max(-6, top - vr.top - 8)}px`;
      clear();
      el.classList.add('is-hover');
    };
    const hide = () => {
      tip.hidden = true;
      clear();
    };
    viz.addEventListener('pointerover', (e) => {
      const el = e.target.closest('[data-tip]');
      if (el && viz.contains(el)) show(el);
    });
    viz.addEventListener('pointerleave', hide);
    viz.addEventListener('focusin', (e) => {
      const el = e.target.closest('[data-tip]');
      if (el) show(el);
    });
    viz.addEventListener('focusout', hide);
  });
}

// "Pokaż 10" / "Pokaż mniej" w kartach z rankingami.
function bindExpand(root) {
  root.querySelectorAll('[data-expand]').forEach((btn) => {
    const card = btn.closest('.panel-card');
    const total = card.querySelectorAll('.hbar').length;
    btn.addEventListener('click', () => {
      const open = card.classList.toggle('expanded');
      btn.innerHTML = open ? `Pokaż mniej ${icon('chevronUp', 14)}` : `Pokaż ${total} ${icon('chevronDown', 14)}`;
    });
  });
}

// Wyróżniony panel premiery (wydanie z ostatnich 14 dni), w kolorach okładki.
function premiereHTML(p, palette) {
  const a = p.album;
  const points = Array.from({ length: 14 }, (_, i) => {
    const d = p.daily[i];
    return d
      ? { value: d.plays, label: String(i + 1), tip: `Dzień ${i + 1} · ${fmtDate(d.day, { day: 'numeric', month: 'short' })}: ${fmtNum(d.plays)} ${playsWord(d.plays)}` }
      : { value: 0, label: String(i + 1), future: true };
  });
  const trackRows = p.tracks
    .slice()
    .sort((x, y) => y.plays - x.plays)
    .map((t) => ({ label: t.title, value: t.plays, tip: `${t.title}: ${fmtNum(t.plays)} ${playsWord(t.plays)} od premiery` }));
  return `<section class="premiere" style="--tint:${palette.glow};--tint-line:${palette.line}">
    <div class="premiere-head">
      <a href="/album/${a.id}" class="premiere-cover">${coverHTML(a.cover, { seed: a.id, cls: 'cover-lg' })}</a>
      <div class="premiere-info">
        <span class="premiere-badge">${icon('calendar', 14)} Premiera</span>
        <h2 class="premiere-title"><a href="/album/${a.id}">${esc(a.title)}</a></h2>
        <p class="muted">${TYPE_LABEL[a.type]} · wydane ${esc(fmtDate(p.start))} · ${tracksLabel(a.trackCount)}</p>
      </div>
      <a class="btn btn-ghost btn-small" href="/admin/wydania/${a.id}">${icon('edit', 14)} Edytuj</a>
    </div>
    <div class="stat-grid premiere-stats">
      ${statTile('Odtworzenia od premiery', fmtNum(p.plays), '', sparklineHTML(p.daily.map((d) => d.plays)))}
      ${statTile('Średnio dziennie', fmtNum(Math.round(p.perDay)))}
      ${statTile('Udział w odtworzeniach', `${Math.round(p.share * 100)}%`, 'wszystkich od premiery')}
      ${statTile('Polubienia', fmtNum(p.likes), 'od premiery')}
      ${statTile('Zalogowani słuchacze', fmtNum(p.listeners))}
    </div>
    <div class="premiere-charts ${trackRows.length > 1 ? 'two' : ''}">
      <div>
        <h3 class="premiere-sub">Odtworzenia w pierwszych 14 dniach</h3>
        ${columnChartHTML(points, { ariaLabel: `Odtworzenia ${a.title} dzień po dniu od premiery`, height: 190 })}
        <p class="muted small chart-caption">Dzień od premiery</p>
      </div>
      ${trackRows.length > 1 ? `<div>
        <h3 class="premiere-sub">Utwory od premiery</h3>
        ${barListHTML(trackRows, { emptyText: '', numbered: false })}
      </div>` : ''}
    </div>
  </section>`;
}

export async function adminDashboardView({ view }) {
  if (!guard(view)) return;
  const s = await api('/admin/stats');
  const palettes = await Promise.all(s.premieres.map((p) => coverPalette(p.album.cover)));
  const t = s.totals;
  const change = pctChange(t.plays30, t.playsPrev30);
  const changeText = change === null
    ? 'nowe odtworzenia'
    : `${change >= 0 ? '▲' : '▼'} ${Math.abs(change)}% vs poprzednie 30 dni`;
  const dailyValues = s.daily.map((d) => d.plays);
  const last = s.daily.length - 1;

  const dailyPoints = s.daily.map((d, i) => ({
    value: d.plays,
    label: i === last || (i % 7 === 0 && last - i >= 4) ? fmtDate(d.day, { day: 'numeric', month: 'short' }) : '',
    tip: `${fmtDate(d.day, { weekday: 'short', day: 'numeric', month: 'long' })}: ${fmtNum(d.plays)} ${playsWord(d.plays)}`,
  }));

  const trackRow = (r) => ({
    label: r.title,
    sub: r.albumTitle,
    cover: r.cover,
    seed: r.albumId ?? r.id,
    value: r.plays,
    tip: `${r.title} · ${r.albumTitle}: ${fmtNum(r.plays)} ${playsWord(r.plays)}`,
  });

  view.innerHTML = shell('/admin', `
    ${s.premieres.map((p, i) => premiereHTML(p, palettes[i] || { line: 'hsl(0 0% 62%)', glow: 'hsl(0 0% 22%)' })).join('')}

    <div class="stat-grid">
      ${statTile('Odtworzenia · 30 dni', fmtNum(t.plays30), `<span class="${change === null || change >= 0 ? 'up' : 'down'}">${changeText}</span>`, sparklineHTML(dailyValues))}
      ${statTile('Odtworzenia · 7 dni', fmtNum(t.plays7), '', sparklineHTML(dailyValues.slice(-7)))}
      ${statTile('Odtworzenia łącznie', fmtNum(t.playsAllTime))}
      ${statTile('Z Discorda · 30 dni', fmtNum(t.discord30), t.plays30 ? `${Math.round((t.discord30 / t.plays30) * 100)}% wszystkich` : '')}
      ${statTile('Konta słuchaczy', fmtNum(t.listeners), `+${fmtNum(t.newListeners30)} w 30 dni`)}
      ${statTile('Polubienia', fmtNum(t.likes))}
      ${statTile('Wydania', fmtNum(t.releases), `${tracksLabel(t.tracks)}${t.drafts ? ` · ${t.drafts} ${t.drafts === 1 ? 'szkic' : 'szkice'}` : ''}`)}
    </div>

    <section class="panel-card">
      <div class="section-head"><h2>Odtworzenia dziennie</h2><span class="muted small">ostatnie 30 dni</span></div>
      ${columnChartHTML(dailyPoints, { ariaLabel: 'Odtworzenia dziennie w ostatnich 30 dniach' })}
    </section>

    <div class="two-col">
      <section class="panel-card">
        <h2>Top utwory · 30 dni</h2>
        ${barListHTML(s.topRecent.map(trackRow), { emptyText: 'Brak odtworzeń w ostatnich 30 dniach.' })}
      </section>
      <section class="panel-card">
        <h2>Top utwory · od początku</h2>
        ${barListHTML(s.topAllTime.map(trackRow), { emptyText: 'Brak odtworzeń.' })}
      </section>
    </div>

    <section class="panel-card">
      <div class="section-head"><h2>Kiedy słuchają</h2><span class="muted small">dzień tygodnia × godzina · ostatnie 30 dni</span></div>
      ${heatmapHTML(s.heatmap)}
    </section>

    <div class="two-col">
      <section class="panel-card">
        <h2>Albumy, EP i single</h2>
        <p class="muted small card-lead">Udział typów wydań w odtworzeniach</p>
        ${shareBarsHTML(s.byType)}
      </section>
      <section class="panel-card">
        <h2>Wydania wg odtworzeń</h2>
        ${barListHTML(s.releases.map((r) => ({
          label: r.title,
          sub: `${TYPE_LABEL[r.type]} · ${STATUS[r.status][0]}`,
          cover: r.cover,
          seed: r.id,
          value: r.plays,
          color: TYPE_COLOR[r.type],
          tip: `${r.title} (${TYPE_LABEL[r.type]}): ${fmtNum(r.plays)} ${playsWord(r.plays)}`,
        })), { emptyText: 'Brak wydań.' })}
        ${s.releases.length ? typeLegendHTML(TYPE_ORDER.filter((ty) => s.releases.some((r) => r.type === ty))) : ''}
      </section>
    </div>

    <div class="two-col">
    <section class="panel-card">
      <h2>Skąd słuchają</h2>
      <p class="muted small card-lead">Odtworzenia na stronie i przez bota Discord</p>
      ${sourceBarHTML(s.sources)}
    </section>
    <section class="panel-card">
      <h2>Zaplanowane premiery</h2>
      ${s.upcoming.length ? `<ul class="upcoming">
        ${s.upcoming.map((a) => `<li><a href="/admin/wydania/${a.id}">
          ${coverHTML(a.cover, { seed: a.id, cls: 'cover-sm' })}
          <span class="rank-text"><span class="rank-title">${esc(a.title)}</span>
          <span class="muted small">${icon('calendar', 13)} ${esc(fmtDateTime(a.publishAt))}</span></span>
          <span class="badge ${a.announce ? 'badge-ok' : 'badge-muted'} upcoming-flag">${a.announce ? `${icon('eye', 13)} Zapowiedziane` : 'Niespodzianka'}</span></a></li>`).join('')}
      </ul>` : '<p class="muted small">Brak zaplanowanych premier. Ustawisz je w edycji wydania → Widoczność → Zaplanowane.</p>'}
    </section>
    </div>`);

  bindTips(view);
  bindExpand(view);
}

// ---------- Lista wydań ----------

export async function adminReleasesView({ view }) {
  if (!guard(view)) return;
  const albums = await api('/admin/albums');
  view.innerHTML = shell('/admin/wydania', `
    <div class="section-head">
      <p class="muted">${albums.length ? `${albums.length} ${albums.length === 1 ? 'wydanie' : 'wydań'}` : ''}</p>
      <a class="btn btn-primary" href="/admin/wydania/nowe">${icon('plus', 16)} Nowe wydanie</a>
    </div>
    ${albums.length ? `
    <div class="admin-table">
      <div class="at-head"><span></span><span>Tytuł</span><span>Status</span><span>Data wydania</span><span>Utwory</span><span>Odtworzenia</span><span></span></div>
      ${albums.map((a) => `
        <a class="at-row" href="/admin/wydania/${a.id}">
          ${coverHTML(a.cover, { seed: a.id, cls: 'cover-sm' })}
          <span class="at-title"><strong>${esc(a.title)}</strong><small class="muted">${TYPE_LABEL[a.type]}</small></span>
          <span>${statusBadge(a)}${a.status === 'scheduled' ? `<small class="muted block">${esc(fmtDateTime(a.publishAt))}${a.announce ? ' · zapowiedziane' : ''}</small>` : ''}</span>
          <span class="muted">${esc(fmtDate(a.releaseDate)) || '—'}</span>
          <span class="muted">${a.trackCount}</span>
          <span class="muted">${fmtNum(a.plays)}</span>
          <span class="at-actions">${icon('chevronRight', 18)}</span>
        </a>`).join('')}
    </div>` : emptyState({
      iconName: 'disc',
      title: 'Nie ma jeszcze żadnych wydań',
      text: 'Utwórz album, EP lub singiel, a potem wgraj do niego utwory.',
      action: '<a class="btn btn-primary" href="/admin/wydania/nowe">Utwórz pierwsze wydanie</a>',
    })}`);
}

// ---------- Edycja wydania ----------

function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function defaultPublishAt() {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  d.setHours(0, 0, 0, 0);
  return toLocalInput(d.toISOString());
}

function titleFromFile(name) {
  return name
    .replace(/\.[^.]+$/, '')
    .replace(/^\d{1,3}[\s._-]+/, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'Bez tytułu';
}

function readDuration(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    let done = false;
    const finish = (d) => {
      if (done) return;
      done = true;
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(d) ? d : 0);
    };
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => finish(audio.duration);
    audio.onerror = () => finish(0);
    setTimeout(() => finish(0), 10000);
    audio.src = url;
  });
}

const uploadHint = (type) => `MP3, WAV, FLAC, M4A, OGG, OPUS — do 300 MB na plik. ${type === 'single'
  ? 'Utwór dostanie tytuł singla.'
  : 'Tytuł zostanie wzięty z nazwy pliku (możesz go potem zmienić).'}`;

export async function adminReleaseView({ view, params }) {
  if (!guard(view)) return;
  const isNew = params.id === 'nowe';
  let album;
  let tracks = [];
  if (isNew) {
    album = { title: '', type: 'single', description: '', cover: null, releaseDate: '', status: 'draft', publishAt: null, announce: false };
  } else {
    ({ album, tracks } = await api(`/admin/albums/${encodeURIComponent(params.id)}`));
  }

  const visibility = album.status === 'draft' ? 'draft' : album.publishAt ? 'scheduled' : 'published';

  view.innerHTML = shell('/admin/wydania', `
    <a class="back-link" href="/admin/wydania">${icon('chevronLeft', 16)} Wszystkie wydania</a>
    <div class="editor">
      <form class="form release-form" novalidate>
        <div class="editor-grid">
          <div class="cover-picker">
            <label class="cover-drop" title="Zmień okładkę">
              <span class="cover-preview">${coverHTML(album.cover, { seed: album.id || 1, cls: 'cover-xl' })}</span>
              <span class="cover-overlay">${icon('image', 28)}<span>Wybierz okładkę</span></span>
              <input type="file" name="cover" accept="image/jpeg,image/png,image/webp,image/gif" hidden>
            </label>
            <button type="button" class="link-btn small" data-remove-cover ${album.cover ? '' : 'hidden'}>Usuń okładkę</button>
            <p class="muted small">Okładka: kwadratowy obraz, najlepiej min. 600×600 px (JPG, PNG, WEBP).</p>

            <div class="vinyl-picker">
              <span class="field-label">Naklejka na winylu</span>
              <label class="vinyl-drop" title="Zmień naklejkę winyla">
                <span class="vinyl-preview">${vinylHTML(album.vinyl || store.site.vinyl || album.cover, { cls: 'vinyl-edit' })}</span>
                <input type="file" name="vinyl" accept="image/png,image/webp,image/jpeg,image/gif" hidden>
              </label>
              <div class="vinyl-actions">
                <button type="button" class="btn btn-ghost btn-small" data-pick-vinyl>${icon('upload', 14)} Wybierz PNG</button>
                <button type="button" class="link-btn small" data-remove-vinyl ${album.vinyl ? '' : 'hidden'}>Usuń naklejkę</button>
              </div>
              <p class="muted small"><span class="vinyl-hint">${album.vinyl ? 'Własna naklejka tego wydania.' : store.site.vinyl ? 'Teraz: domyślna naklejka z ustawień.' : 'Teraz: okładka (brak naklejki).'}</span>
                Środek płyty — najlepiej kwadratowy PNG, np. 800×800 px. Wszystko poza kołem zostanie przycięte.</p>
            </div>
          </div>
          <div class="editor-fields">
            <label class="field"><span>Tytuł</span>
              <input name="title" value="${esc(album.title)}" maxlength="200" required ${isNew ? 'autofocus' : ''}>
            </label>
            <div class="field-row">
              <label class="field"><span>Typ</span>
                <select name="type">
                  ${Object.entries(TYPE_LABEL).map(([v, l]) => `<option value="${v}" ${album.type === v ? 'selected' : ''}>${l}</option>`).join('')}
                </select>
              </label>
              <label class="field"><span>Data wydania</span>
                <input type="date" name="releaseDate" value="${esc(album.releaseDate || '')}">
              </label>
            </div>
            <label class="field"><span>Opis <small class="muted">(opcjonalnie)</small></span>
              <textarea name="description" rows="3" maxlength="5000">${esc(album.description)}</textarea>
            </label>
            <fieldset class="field visibility">
              <legend>Widoczność</legend>
              <label class="radio"><input type="radio" name="visibility" value="draft" ${visibility === 'draft' ? 'checked' : ''}>
                <span><strong>Szkic</strong><small class="muted">Widzisz je tylko Ty.</small></span></label>
              <label class="radio"><input type="radio" name="visibility" value="published" ${visibility === 'published' ? 'checked' : ''}>
                <span><strong>Opublikowane</strong><small class="muted">Widoczne dla wszystkich od razu.</small></span></label>
              <label class="radio"><input type="radio" name="visibility" value="scheduled" ${visibility === 'scheduled' ? 'checked' : ''}>
                <span><strong>Zaplanowana premiera</strong><small class="muted">Pojawi się automatycznie o wybranej porze.</small></span></label>
              <div class="schedule-box" ${visibility === 'scheduled' ? '' : 'hidden'}>
                <label class="field schedule-field">
                  <span>Data i godzina premiery</span>
                  <input type="datetime-local" name="publishAt" value="${esc(toLocalInput(album.publishAt) || defaultPublishAt())}">
                </label>
                <label class="check">
                  <input type="checkbox" name="announce" ${album.announce ? 'checked' : ''}>
                  <span><strong>Zapowiedz premierę na stronie głównej</strong>
                  <small class="muted">Słuchacze zobaczą okładkę, tytuł, datę i odliczanie. Utwory będą dostępne dopiero od premiery.
                  Bez zaznaczenia premiera zostaje niespodzianką.</small></span>
                </label>
              </div>
            </fieldset>
            <p class="form-error" hidden></p>
            <div class="form-actions left">
              <button class="btn btn-primary" type="submit">${isNew ? 'Utwórz wydanie' : 'Zapisz zmiany'}</button>
              ${isNew ? '' : `<a class="btn btn-ghost" href="/album/${album.id}">${icon('eye', 16)} Podgląd</a>
                <button type="button" class="btn btn-danger-ghost" data-delete>${icon('trash', 16)} Usuń wydanie</button>`}
            </div>
          </div>
        </div>
      </form>

      ${isNew ? '<p class="notice">Po utworzeniu wydania będzie można wgrać do niego utwory.</p>' : `
      <section class="panel-card tracks-editor">
        <div class="section-head">
          <h2>Utwory</h2>
          <span class="muted small tracks-summary"></span>
        </div>
        <div class="te-list"></div>
        <label class="dropzone">
          <input type="file" accept="audio/*,.mp3,.wav,.flac,.m4a,.ogg,.opus,.aac" multiple hidden>
          ${icon('upload', 28)}
          <strong>Przeciągnij pliki audio tutaj lub kliknij, aby wybrać</strong>
          <span class="muted small upload-hint">${uploadHint(album.type)}</span>
        </label>
        <div class="upload-list"></div>
      </section>`}
    </div>`);

  // ----- Formularz wydania -----
  const form = view.querySelector('.release-form');
  const error = form.querySelector('.form-error');
  const coverInput = form.elements.cover;
  const vinylInput = form.elements.vinyl;
  let removeCover = false;
  let removeVinyl = false;

  const setVinylPreview = (label, hint) => {
    form.querySelector('.vinyl-preview').innerHTML = vinylHTML(label, { cls: 'vinyl-edit' });
    form.querySelector('.vinyl-hint').textContent = hint;
  };
  form.querySelector('[data-pick-vinyl]').addEventListener('click', () => vinylInput.click());
  vinylInput.addEventListener('change', () => {
    const file = vinylInput.files[0];
    if (!file) return;
    removeVinyl = false;
    setVinylPreview(URL.createObjectURL(file), 'Nowa naklejka — zapisz zmiany.');
    form.querySelector('[data-remove-vinyl]').hidden = false;
  });
  form.querySelector('[data-remove-vinyl]').addEventListener('click', (e) => {
    removeVinyl = true;
    vinylInput.value = '';
    setVinylPreview(store.site.vinyl || album.cover, store.site.vinyl ? 'Będzie użyta domyślna naklejka.' : 'Będzie użyta okładka.');
    e.target.hidden = true;
  });

  form.querySelectorAll('input[name="visibility"]').forEach((r) => r.addEventListener('change', () => {
    form.querySelector('.schedule-box').hidden = form.elements.visibility.value !== 'scheduled';
  }));

  coverInput.addEventListener('change', () => {
    const file = coverInput.files[0];
    if (!file) return;
    removeCover = false;
    const url = URL.createObjectURL(file);
    form.querySelector('.cover-preview').innerHTML = `<img class="cover cover-xl" src="${url}" alt="">`;
    form.querySelector('[data-remove-cover]').hidden = false;
  });
  form.querySelector('[data-remove-cover]').addEventListener('click', (e) => {
    removeCover = true;
    coverInput.value = '';
    form.querySelector('.cover-preview').innerHTML = coverHTML(null, { seed: album.id || 1, cls: 'cover-xl' });
    e.target.hidden = true;
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.hidden = true;
    const fd = new FormData();
    fd.set('title', form.elements.title.value.trim());
    fd.set('type', form.elements.type.value);
    fd.set('releaseDate', form.elements.releaseDate.value);
    fd.set('description', form.elements.description.value);
    const vis = form.elements.visibility.value;
    fd.set('visibility', vis);
    if (vis === 'scheduled') {
      const local = form.elements.publishAt.value;
      if (!local) {
        error.textContent = 'Podaj datę i godzinę premiery';
        error.hidden = false;
        return;
      }
      fd.set('publishAt', new Date(local).toISOString());
    }
    // Zapowiedź działa tylko dla zaplanowanej premiery — po publikacji staje się zwykłym wydaniem.
    fd.set('announce', vis === 'scheduled' && form.elements.announce.checked ? '1' : '0');
    if (coverInput.files[0]) fd.set('cover', coverInput.files[0]);
    else if (removeCover) fd.set('removeCover', '1');
    if (vinylInput.files[0]) fd.set('vinyl', vinylInput.files[0]);
    else if (removeVinyl) fd.set('removeVinyl', '1');

    if (!fd.get('title')) {
      error.textContent = 'Tytuł jest wymagany';
      error.hidden = false;
      form.elements.title.focus();
      return;
    }

    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const res = await api(isNew ? '/admin/albums' : `/admin/albums/${album.id}`, { method: isNew ? 'POST' : 'PATCH', form: fd });
      if (isNew) {
        toast('Wydanie utworzone — teraz dodaj utwory');
        navigate(`/admin/wydania/${res.album.id}`, { replace: true });
      } else {
        update(res);
        // Odtwarzacz od razu pokazuje nową okładkę, naklejkę winyla i tytuły.
        player.patchAlbum(album.id, { cover: album.cover, vinyl: album.vinyl, albumTitle: album.title });
        tracks.forEach((t) => player.patchTrack(t.id, { title: t.title }));
        view.querySelector('.upload-hint').textContent = uploadHint(album.type);
        toast('Zapisano zmiany');
        btn.disabled = false;
        removeCover = false;
        removeVinyl = false;
        coverInput.value = '';
        vinylInput.value = '';
      }
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      btn.disabled = false;
    }
  });

  form.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Usunąć wydanie?',
      text: `„${album.title}” i wszystkie jego utwory (${tracks.length}) zostaną trwale usunięte razem z plikami i statystykami. Tej operacji nie można cofnąć.`,
      confirmText: 'Usuń na zawsze',
    });
    if (!ok) return;
    try {
      await api(`/admin/albums/${album.id}`, { method: 'DELETE' });
      toast('Wydanie usunięte');
      navigate('/admin/wydania', { replace: true });
    } catch (err) {
      toastError(err);
    }
  });

  if (isNew) return;

  // ----- Lista utworów -----
  const listEl = view.querySelector('.te-list');
  const summaryEl = view.querySelector('.tracks-summary');

  function renderTracks() {
    const total = tracks.reduce((s, t) => s + (t.duration || 0), 0);
    summaryEl.textContent = tracks.length ? `${tracksLabel(tracks.length)} · ${fmtTotal(total)}` : '';
    if (!tracks.length) {
      listEl.innerHTML = '<p class="muted small">Brak utworów. Wgraj pliki poniżej.</p>';
      return;
    }
    listEl.innerHTML = tracks.map((t, i) => `
      <div class="te-row" data-id="${t.id}">
        <span class="te-num">${i + 1}</span>
        <button class="icon-btn" data-act="play" aria-label="Odsłuchaj">${icon(player.current?.id === t.id && player.playing ? 'pause' : 'play', 16)}</button>
        <input class="te-title" value="${esc(t.title)}" maxlength="200" aria-label="Tytuł utworu">
        <span class="muted small te-meta">${fmtTime(t.duration)} · ${fmtNum(t.plays)} odtw.</span>
        <button class="btn btn-small ${t.lyrics ? 'btn-soft' : 'btn-ghost'}" data-act="lyrics">${icon('mic', 14)} ${t.lyrics ? 'Tekst ✓' : 'Dodaj tekst'}</button>
        <span class="te-order">
          <button class="icon-btn" data-act="up" aria-label="Przesuń wyżej" ${i === 0 ? 'disabled' : ''}>${icon('arrowUp', 16)}</button>
          <button class="icon-btn" data-act="down" aria-label="Przesuń niżej" ${i === tracks.length - 1 ? 'disabled' : ''}>${icon('arrowDown', 16)}</button>
        </span>
        <button class="icon-btn danger" data-act="delete" aria-label="Usuń utwór">${icon('trash', 16)}</button>
      </div>`).join('');
  }
  renderTracks();

  const update = (res) => {
    tracks = res.tracks;
    album = res.album;
    renderTracks();
  };

  listEl.addEventListener('change', async (e) => {
    const input = e.target.closest('.te-title');
    if (!input) return;
    const id = Number(input.closest('.te-row').dataset.id);
    const title = input.value.trim();
    const track = tracks.find((t) => t.id === id);
    if (!title) {
      input.value = track.title;
      return;
    }
    try {
      update(await api(`/admin/tracks/${id}`, { method: 'PATCH', body: { title } }));
      player.patchTrack(id, { title });
      toast('Zapisano tytuł');
    } catch (err) {
      toastError(err);
    }
  });
  listEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.closest('.te-title')) e.target.blur();
  });

  listEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const id = Number(btn.closest('.te-row').dataset.id);
    const index = tracks.findIndex((t) => t.id === id);
    const track = tracks[index];
    const act = btn.dataset.act;

    if (act === 'play') {
      if (player.current?.id === id) player.toggle();
      else player.playContext(tracks, index, { name: album.title, url: `/admin/wydania/${album.id}` });
      return;
    }
    if (act === 'lyrics') return editLyrics(track);
    if (act === 'up' || act === 'down') {
      const ids = tracks.map((t) => t.id);
      const j = act === 'up' ? index - 1 : index + 1;
      [ids[index], ids[j]] = [ids[j], ids[index]];
      try {
        update(await api(`/admin/albums/${album.id}/order`, { method: 'PUT', body: { trackIds: ids } }));
      } catch (err) {
        toastError(err);
      }
      return;
    }
    if (act === 'delete') {
      const ok = await confirmDialog({
        title: 'Usunąć utwór?',
        text: `„${track.title}” zostanie trwale usunięty razem z plikiem, polubieniami i statystykami.`,
      });
      if (!ok) return;
      try {
        update(await api(`/admin/tracks/${id}`, { method: 'DELETE' }));
        toast('Utwór usunięty');
      } catch (err) {
        toastError(err);
      }
    }
  });

  function editLyrics(track) {
    const modal = openModal({
      title: `Tekst: ${track.title}`,
      wide: true,
      body: `<form class="form">
        <label class="field"><span>Tekst piosenki</span>
          <textarea name="lyrics" rows="16" maxlength="20000" class="lyrics-input" autofocus>${esc(track.lyrics)}</textarea>
        </label>
        <div class="form-actions">
          <button type="button" class="btn btn-ghost" data-cancel>Anuluj</button>
          <button class="btn btn-primary">Zapisz tekst</button>
        </div>
      </form>`,
    });
    const f = modal.body.querySelector('form');
    modal.body.querySelector('[data-cancel]').onclick = () => modal.close();
    f.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const lyrics = f.elements.lyrics.value;
        update(await api(`/admin/tracks/${track.id}`, { method: 'PATCH', body: { lyrics } }));
        player.patchTrack(track.id, { hasLyrics: Boolean(lyrics.trim()) });
        clearLyricsCache(track.id);
        modal.close();
        toast('Zapisano tekst');
      } catch (err) {
        toastError(err);
      }
    };
  }

  // ----- Wgrywanie plików -----
  const drop = view.querySelector('.dropzone');
  const fileInput = drop.querySelector('input');
  const uploads = view.querySelector('.upload-list');
  let queue = Promise.resolve();

  function enqueue(files) {
    for (const file of files) {
      const row = h(`<div class="upload-row">
        ${icon('music', 16)}
        <span class="upload-name">${esc(file.name)}</span>
        <span class="upload-bar"><i></i></span>
        <span class="upload-status muted small">w kolejce</span>
      </div>`);
      uploads.append(row);
      queue = queue.then(() => uploadOne(file, row));
    }
  }

  async function uploadOne(file, row) {
    const status = row.querySelector('.upload-status');
    const bar = row.querySelector('.upload-bar i');
    status.textContent = 'odczyt…';
    const duration = await readDuration(file);
    const fd = new FormData();
    fd.set('title', titleFromFile(file.name));
    fd.set('duration', String(duration));
    fd.set('audio', file);
    try {
      const res = await uploadWithProgress(`/admin/albums/${album.id}/tracks`, fd, {
        onProgress: (p) => {
          bar.style.width = `${Math.round(p * 100)}%`;
          status.textContent = `${Math.round(p * 100)}%`;
        },
      });
      update(res);
      row.classList.add('done');
      status.textContent = 'gotowe';
      setTimeout(() => row.remove(), 2500);
    } catch (err) {
      row.classList.add('failed');
      status.textContent = err.message;
    }
  }

  fileInput.addEventListener('change', () => {
    enqueue([...fileInput.files]);
    fileInput.value = '';
  });
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    enqueue([...e.dataTransfer.files].filter((f) => f.type.startsWith('audio/') || /\.(mp3|wav|flac|m4a|ogg|oga|opus|aac|webm)$/i.test(f.name)));
  });

  // Ikony play/pauza na liście odświeżają się razem z odtwarzaczem.
  const onState = () => {
    listEl.querySelectorAll('.te-row').forEach((row) => {
      const btn = row.querySelector('[data-act="play"]');
      const active = player.current?.id === Number(row.dataset.id) && player.playing;
      btn.innerHTML = icon(active ? 'pause' : 'play', 16);
    });
  };
  player.addEventListener('state', onState);
  player.addEventListener('track', onState);
  return () => {
    player.removeEventListener('state', onState);
    player.removeEventListener('track', onState);
  };
}

// ---------- Ustawienia ----------

export async function adminSettingsView({ view }) {
  if (!guard(view)) return;
  const s = await api('/admin/settings');
  view.innerHTML = shell('/admin/ustawienia', `
    <div class="two-col settings">
      <section class="panel-card">
        <h2>Strona</h2>
        <form class="form site-form" novalidate>
          <label class="field"><span>Nazwa artysty <small class="muted">(tytuł karty przeglądarki, stopka wydań)</small></span>
            <input name="name" value="${esc(s.name)}" maxlength="100" required>
          </label>
          <div class="field">
            <span>Domyślna naklejka winyla <small class="muted">(dla wydań bez własnej)</small></span>
            <div class="image-picker">
              <div class="vinyl-preview vinyl-preview-sm">${vinylHTML(s.vinyl, { cls: 'vinyl-edit' })}</div>
              <div class="image-actions">
                <label class="btn btn-ghost btn-small">${icon('upload', 14)} Wybierz PNG
                  <input type="file" name="vinyl" accept="image/png,image/webp,image/jpeg,image/gif" hidden>
                </label>
                <button type="button" class="link-btn small" data-remove-vinyl ${s.vinyl ? '' : 'hidden'}>Usuń naklejkę</button>
              </div>
            </div>
          </div>
          <label class="field"><span>Kolor akcentu</span>
            <span class="color-row">
              <input type="color" name="accent" value="${esc(s.accent)}">
              <code class="accent-code">${esc(s.accent)}</code>
              ${['#ffffff', '#e8a23a', '#ff5500', '#1ed760', '#4cc9f0'].map((c) => `<button type="button" class="swatch" data-color="${c}" style="background:${c}" aria-label="Kolor ${c}"></button>`).join('')}
            </span>
          </label>
          <p class="form-error" hidden></p>
          <div class="form-actions left"><button class="btn btn-primary">Zapisz</button></div>
        </form>
      </section>
      <section class="panel-card">
        <h2>Zmień hasło</h2>
        <form class="form pass-form" novalidate>
          <label class="field"><span>Obecne hasło</span><input type="password" name="current" autocomplete="current-password" required></label>
          <label class="field"><span>Nowe hasło <small class="muted">(min. 8 znaków)</small></span><input type="password" name="next" autocomplete="new-password" minlength="8" required></label>
          <label class="field"><span>Powtórz nowe hasło</span><input type="password" name="next2" autocomplete="new-password" minlength="8" required></label>
          <p class="form-error" hidden></p>
          <div class="form-actions left"><button class="btn btn-primary">Zmień hasło</button></div>
        </form>
      </section>
    </div>`);

  // Profil
  const form = view.querySelector('.site-form');
  const err = form.querySelector('.form-error');
  const vinylInput = form.elements.vinyl;
  const accent = form.elements.accent;
  let removeVinyl = false;

  vinylInput.addEventListener('change', () => {
    const file = vinylInput.files[0];
    if (!file) return;
    removeVinyl = false;
    form.querySelector('.vinyl-preview').innerHTML = vinylHTML(URL.createObjectURL(file), { cls: 'vinyl-edit' });
    form.querySelector('[data-remove-vinyl]').hidden = false;
  });
  form.querySelector('[data-remove-vinyl]').addEventListener('click', (e) => {
    removeVinyl = true;
    vinylInput.value = '';
    form.querySelector('.vinyl-preview').innerHTML = vinylHTML(null, { cls: 'vinyl-edit' });
    e.target.hidden = true;
  });

  accent.addEventListener('input', () => {
    form.querySelector('.accent-code').textContent = accent.value;
  });
  form.querySelectorAll('[data-color]').forEach((b) => b.addEventListener('click', () => {
    accent.value = b.dataset.color;
    form.querySelector('.accent-code').textContent = accent.value;
  }));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.hidden = true;
    const fd = new FormData();
    fd.set('name', form.elements.name.value.trim());
    fd.set('accent', accent.value);
    if (vinylInput.files[0]) fd.set('vinyl', vinylInput.files[0]);
    else if (removeVinyl) fd.set('removeVinyl', '1');
    try {
      applySite(await api('/admin/settings', { method: 'PATCH', form: fd }));
      vinylInput.value = '';
      removeVinyl = false;
      toast('Zapisano ustawienia');
    } catch (error) {
      err.textContent = error.message;
      err.hidden = false;
    }
  });

  // Hasło
  const pass = view.querySelector('.pass-form');
  const perr = pass.querySelector('.form-error');
  pass.addEventListener('submit', async (e) => {
    e.preventDefault();
    perr.hidden = true;
    const { current, next, next2 } = pass.elements;
    if (next.value !== next2.value) {
      perr.textContent = 'Nowe hasła nie są takie same';
      perr.hidden = false;
      return;
    }
    try {
      await api('/auth/password', { method: 'POST', body: { current: current.value, next: next.value } });
      pass.reset();
      toast('Hasło zmienione');
    } catch (error) {
      perr.textContent = error.message;
      perr.hidden = false;
    }
  });
}

// ---------- Użytkownicy (strona prywatna) ----------

function relTime(iso) {
  if (!iso) return 'nigdy';
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 90) return 'przed chwilą';
  if (diff < 3600) return `${Math.round(diff / 60)} min temu`;
  if (diff < 86400) return `${Math.round(diff / 3600)} godz. temu`;
  if (diff < 2 * 86400) return 'wczoraj';
  if (diff < 30 * 86400) return `${Math.round(diff / 86400)} dni temu`;
  return fmtDate(iso);
}

// "Chrome · Windows" z nagłówka User-Agent.
function deviceLabel(ua) {
  if (!ua) return '—';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /node|undici|curl/i.test(ua) ? 'skrypt' : 'inna';
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS'
    : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return [browser, os].filter(Boolean).join(' · ');
}

const EVENT = {
  login: ['Zalogowanie', 'badge-ok'],
  failed: ['Złe hasło', 'badge-warn'],
  blocked: ['Próba z zablokowanego konta', 'badge-danger'],
  invite: ['Konto z zaproszenia', 'badge-ok'],
  reset: ['Nowe hasło z linku', 'badge-muted'],
};
const INVITE_STATUS = {
  active: ['Aktywne', 'badge-ok'],
  used: ['Wykorzystane', 'badge-muted'],
  expired: ['Wygasło', 'badge-muted'],
  revoked: ['Anulowane', 'badge-muted'],
};

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Skopiowano link');
  } catch {
    toast('Zaznacz link i skopiuj go ręcznie', 'error');
  }
}

// Okienko z gotowym linkiem do wysłania znajomemu.
function linkDialog({ title, text, link }) {
  const modal = openModal({
    title,
    body: `<p class="muted">${esc(text)}</p>
      <div class="link-box"><input class="link-input" value="${esc(link)}" readonly aria-label="Link"></div>
      <div class="form-actions"><button class="btn btn-primary" data-copy>${icon('check', 16)} Kopiuj link</button></div>`,
  });
  const input = modal.body.querySelector('.link-input');
  setTimeout(() => input.select(), 30);
  modal.body.querySelector('[data-copy]').onclick = () => copyText(link);
}

const randomPassword = () => {
  const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((b) => chars[b % chars.length]).join('');
};

export async function adminUsersView({ view }) {
  if (!guard(view)) return;
  let [users, invites, logins] = await Promise.all([api('/admin/users'), api('/admin/invites'), api('/admin/logins')]);
  let loginFilter = '';

  view.innerHTML = shell('/admin/uzytkownicy', `
    <div class="two-col">
      <section class="panel-card">
        <h2>Zaproś znajomego</h2>
        <p class="muted small card-lead">Jednorazowy link ważny 7 dni. Znajomy sam wybierze login i hasło.</p>
        <form class="form invite-form" novalidate>
          <label class="field"><span>Dla kogo <small class="muted">(tylko dla Ciebie, np. „Kasia”)</small></span>
            <input name="note" maxlength="80" placeholder="Imię albo notatka">
          </label>
          <div class="form-actions left"><button class="btn btn-primary">${icon('plus', 16)} Utwórz link</button></div>
        </form>
      </section>
      <section class="panel-card">
        <h2>Załóż konto ręcznie</h2>
        <p class="muted small card-lead">Przekaż znajomemu login i hasło; hasło może potem zmienić.</p>
        <form class="form user-form" novalidate>
          <div class="field-row">
            <label class="field"><span>Nazwa użytkownika</span><input name="username" maxlength="30" autocomplete="off" required></label>
            <label class="field"><span>Hasło startowe</span><input name="password" minlength="8" autocomplete="new-password" required></label>
          </div>
          <p class="form-error" hidden></p>
          <div class="form-actions left">
            <button class="btn btn-primary">Utwórz konto</button>
            <button type="button" class="btn btn-ghost" data-gen>Wylosuj hasło</button>
          </div>
        </form>
      </section>
    </div>

    <section class="panel-card">
      <div class="section-head"><h2>Użytkownicy</h2><span class="muted small users-count"></span></div>
      <div class="scroll"><table class="stack users-table">
        <thead><tr><th>Użytkownik</th><th>Ostatnio</th><th>Odsłuchy</th><th>Polubienia</th><th>Konto od</th><th></th></tr></thead>
        <tbody></tbody>
      </table></div>
    </section>

    <section class="panel-card">
      <h2>Zaproszenia</h2>
      <div class="invites-list"></div>
    </section>

    <section class="panel-card">
      <div class="section-head">
        <h2>Historia logowań</h2>
        <label class="field login-filter"><select aria-label="Pokaż osobę"></select></label>
      </div>
      <div class="scroll"><table class="stack logins-table">
        <thead><tr><th>Kiedy</th><th>Kto</th><th>Zdarzenie</th><th>Urządzenie</th><th>Adres IP</th></tr></thead>
        <tbody></tbody>
      </table></div>
    </section>`);

  const $ = (s) => view.querySelector(s);

  function renderUsers() {
    $('.users-count').textContent = `${users.length} ${users.length === 1 ? 'konto' : 'kont'}`;
    $('.users-table tbody').innerHTML = users.map((u) => `
      <tr data-id="${u.id}" class="${u.blocked ? 'is-blocked' : ''}">
        <td data-l="Użytkownik"><span class="user-cell"><span class="user-avatar">${esc(u.username.charAt(0).toUpperCase())}</span>
          <b>${esc(u.username)}</b>
          ${u.role === 'admin' ? '<span class="badge badge-muted">admin</span>' : ''}
          ${u.me ? '<span class="badge badge-muted">Ty</span>' : ''}
          ${u.blocked ? '<span class="badge badge-danger">zablokowany</span>' : ''}</span></td>
        <td data-l="Ostatnio" title="${esc(u.lastSeenAt ? fmtDateTime(u.lastSeenAt) : '')}">${esc(relTime(u.lastSeenAt))}</td>
        <td data-l="Odsłuchy" class="num-cell">${fmtNum(u.plays)}</td>
        <td data-l="Polubienia" class="num-cell">${fmtNum(u.likes)}</td>
        <td data-l="Konto od">${esc(fmtDate(u.createdAt))}</td>
        <td class="row-actions"><button class="icon-btn" data-user-menu aria-label="Opcje: ${esc(u.username)}">${icon('more', 18)}</button></td>
      </tr>`).join('');
  }

  function renderInvites() {
    $('.invites-list').innerHTML = invites.length ? `<div class="scroll"><table class="stack">
      <thead><tr><th>Dla kogo</th><th>Status</th><th>Utworzone</th><th>Ważne do</th><th></th></tr></thead>
      <tbody>${invites.map((i) => {
        const [label, cls] = INVITE_STATUS[i.status];
        return `<tr>
          <td data-l="Dla kogo">${esc(i.note || '—')}</td>
          <td data-l="Status"><span class="badge ${cls}">${label}</span>${i.usedBy ? ` <span class="muted small">przez ${esc(i.usedBy)}</span>` : ''}</td>
          <td data-l="Utworzone">${esc(fmtDateTime(i.createdAt))}</td>
          <td data-l="Ważne do">${esc(fmtDateTime(i.expiresAt))}</td>
          <td class="row-actions">${i.status === 'active' ? `<button class="btn btn-ghost btn-small" data-revoke="${i.id}">Anuluj</button>` : ''}</td>
        </tr>`;
      }).join('')}</tbody></table></div>`
      : '<p class="muted small">Nie utworzono jeszcze żadnego zaproszenia.</p>';
  }

  function renderLogins() {
    const select = $('.login-filter select');
    select.innerHTML = `<option value="">Wszyscy</option>${users.map((u) => `<option value="${u.id}" ${String(u.id) === loginFilter ? 'selected' : ''}>${esc(u.username)}</option>`).join('')}`;
    $('.logins-table tbody').innerHTML = logins.length ? logins.map((g) => {
      const [label, cls] = EVENT[g.event] ?? [g.event, 'badge-muted'];
      return `<tr>
        <td data-l="Kiedy" title="${esc(fmtDateTime(g.at))}">${esc(relTime(g.at))}</td>
        <td data-l="Kto">${esc(g.username || '—')}</td>
        <td data-l="Zdarzenie"><span class="badge ${cls}">${esc(label)}</span></td>
        <td data-l="Urządzenie">${esc(deviceLabel(g.userAgent))}</td>
        <td data-l="Adres IP" class="mono-cell">${esc(g.ip || '—')}</td>
      </tr>`;
    }).join('') : '<tr><td colspan="5" class="muted">Brak zdarzeń.</td></tr>';
  }

  renderUsers();
  renderInvites();
  renderLogins();

  // Zaproszenia
  const inviteForm = $('.invite-form');
  inviteForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/admin/invites', { method: 'POST', body: { note: inviteForm.elements.note.value.trim() } });
      invites = res.invites;
      renderInvites();
      inviteForm.reset();
      linkDialog({
        title: 'Link z zaproszeniem',
        text: `Wyślij ten link znajomemu (np. w prywatnej wiadomości). Działa jeden raz przez ${res.days} dni. Nie pokażę go ponownie.`,
        link: `${location.origin}/zaproszenie/${res.token}`,
      });
    } catch (err) {
      toastError(err);
    }
  });
  $('.invites-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-revoke]');
    if (!btn) return;
    try {
      invites = await api(`/admin/invites/${btn.dataset.revoke}`, { method: 'DELETE' });
      renderInvites();
      toast('Zaproszenie anulowane');
    } catch (err) {
      toastError(err);
    }
  });

  // Ręczne konto
  const userForm = $('.user-form');
  const userError = userForm.querySelector('.form-error');
  userForm.querySelector('[data-gen]').addEventListener('click', () => {
    userForm.elements.password.value = randomPassword();
  });
  userForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    userError.hidden = true;
    const username = userForm.elements.username.value.trim();
    const password = userForm.elements.password.value;
    try {
      users = await api('/admin/users', { method: 'POST', body: { username, password } });
      renderUsers();
      renderLogins();
      userForm.reset();
      openModal({
        title: 'Konto utworzone',
        body: `<p class="muted">Przekaż te dane znajomemu prywatnie. Hasła nie zobaczysz już nigdzie indziej.</p>
          <div class="link-box"><input class="link-input" value="${esc(`Strona: ${location.origin}  Login: ${username}  Hasło: ${password}`)}" readonly></div>`,
      });
    } catch (err) {
      userError.textContent = err.message;
      userError.hidden = false;
    }
  });

  // Akcje przy użytkowniku
  const patchUser = async (id, body, message) => {
    try {
      users = await api(`/admin/users/${id}`, { method: 'PATCH', body });
      renderUsers();
      toast(message);
    } catch (err) {
      toastError(err);
    }
  };
  $('.users-table').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-user-menu]');
    if (!btn) return;
    const user = users.find((u) => u.id === Number(btn.closest('tr').dataset.id));
    openMenu(btn, [
      {
        label: 'Link do zmiany hasła',
        icon: 'edit',
        onClick: async () => {
          try {
            const res = await api(`/admin/users/${user.id}/reset`, { method: 'POST' });
            linkDialog({
              title: `Nowe hasło dla ${user.username}`,
              text: `Wyślij ten link osobie ${user.username}. Ustawi nim nowe hasło; działa raz przez ${res.hours} godziny.`,
              link: `${location.origin}/reset-hasla/${res.token}`,
            });
          } catch (err) {
            toastError(err);
          }
        },
      },
      {
        label: 'Ustaw hasło ręcznie',
        icon: 'settings',
        onClick: async () => {
          const password = await promptDialog({ title: `Nowe hasło: ${user.username}`, label: 'Hasło (min. 8 znaków)', value: randomPassword(), confirmText: 'Ustaw hasło' });
          if (password) patchUser(user.id, { password }, 'Hasło zmienione — inne urządzenia zostały wylogowane');
        },
      },
      user.me ? null : {
        label: user.blocked ? 'Odblokuj' : 'Zablokuj (wyloguje wszędzie)',
        icon: user.blocked ? 'check' : 'close',
        onClick: () => patchUser(user.id, { blocked: !user.blocked }, user.blocked ? `${user.username} odblokowany` : `${user.username} zablokowany i wylogowany`),
      },
      {
        label: 'Historia logowań',
        icon: 'clock',
        onClick: async () => {
          loginFilter = String(user.id);
          logins = await api(`/admin/logins?user=${user.id}`).catch(() => logins);
          renderLogins();
          $('.logins-table').scrollIntoView({ behavior: 'smooth', block: 'center' });
        },
      },
      user.me ? null : 'sep',
      user.me ? null : {
        label: 'Usuń konto',
        icon: 'trash',
        danger: true,
        onClick: async () => {
          const ok = await confirmDialog({
            title: `Usunąć konto ${user.username}?`,
            text: 'Konto, jego polubienia i playlisty zostaną trwale usunięte, a osoba zostanie wylogowana. Odsłuchy zostaną w statystykach bez nazwy. Tej operacji nie można cofnąć.',
            confirmText: 'Usuń konto',
          });
          if (!ok) return;
          try {
            users = await api(`/admin/users/${user.id}`, { method: 'DELETE' });
            renderUsers();
            renderLogins();
            toast('Konto usunięte');
          } catch (err) {
            toastError(err);
          }
        },
      },
    ]);
  });

  // Filtr historii logowań
  $('.login-filter select').addEventListener('change', async (e) => {
    loginFilter = e.target.value;
    try {
      logins = await api(`/admin/logins${loginFilter ? `?user=${loginFilter}` : ''}`);
      renderLogins();
    } catch (err) {
      toastError(err);
    }
  });
}
