import './style.css';
import {
  nearestNodes, searchNodes, groupDepartures, flatDepartures, placeOf, formatTimes, subLabel, age, formatDistance, clock,
  stopKey, lineKey, stopBatches, makePin, pinId, pinStatus, countdownExact,
} from './core.js';
import { store } from './store.js';
import { backupFileName } from './backup.js';
import { installHint, isIos } from './install.js';

const API = (import.meta.env.VITE_API_BASE ?? '').replace(/\/$/, '');
const REFRESH_MS = 25_000;
const NEAREST = 4;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const app = {
  nodes: [],
  position: store.position, // { lat, lon, at, manual }
  candidates: [], // [{ node, dist }]
  index: 0,
  data: null, // { nodeId, departures, fetchedAt (ms), live: bool, error }
  loading: false,
  gpsError: null,
  expanded: new Set(), // rozbalené sloupky, jen v této relaci
  pinData: null, // odjezdy ze zastávek připnutých spojů, které nejsou v zobrazeném uzlu
  deps: new Map(), // id -> informace o odjezdu, na který se dá klepnout / který se dá připnout
};

// ---------- data ----------

async function loadStops() {
  const res = await fetch('data/stops-pid.json');
  if (!res.ok) throw new Error(`zastávky: HTTP ${res.status}`);
  app.nodes = (await res.json()).nodes;
}

function current() {
  return app.candidates[app.index]?.node ?? null;
}

async function refresh() {
  const node = current();
  if (!node || app.loading) return;
  app.loading = true;
  renderStatus();
  try {
    const parts = await Promise.all(stopBatches(node).map(async (ids) => {
      const res = await fetch(`${API}/v1/departures?region=pid&stops=${ids.map(encodeURIComponent).join(',')}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }));
    if (current() !== node) return;
    const fetchedAt = Math.min(...parts.map((p) => Date.parse(p.fetchedAt)));
    app.data = { nodeId: node.id, departures: parts.flatMap((p) => p.departures), fetchedAt, live: !parts.some((p) => p.stale) };
    store.saveDepartures(node.id, { departures: app.data.departures, fetchedAt });
  } catch (err) {
    if (current() !== node) return;
    const saved = app.data?.nodeId === node.id ? app.data : store.departures(node.id);
    app.data = { nodeId: node.id, departures: saved?.departures ?? [], fetchedAt: saved?.fetchedAt ?? null, live: false, error: navigator.onLine ? 'error' : 'offline' };
  } finally {
    app.loading = false;
    render();
    syncPins();
  }
}

// Připnuté spoje: odjezdy ze zastávek, které nejsou v zobrazeném uzlu, se stahují zvlášť.
async function refreshPins() {
  const own = new Set((current()?.s ?? []).flatMap((x) => x.g));
  const ids = [...new Set(store.pins.map((p) => p.stopId).filter((id) => !own.has(id)))];
  if (!ids.length) { app.pinData = null; syncPins(); return; }
  try {
    const batches = [];
    for (let i = 0; i < ids.length; i += 30) batches.push(ids.slice(i, i + 30));
    const parts = await Promise.all(batches.map(async (b) => {
      const res = await fetch(`${API}/v1/departures?region=pid&stops=${b.map(encodeURIComponent).join(',')}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }));
    app.pinData = { departures: parts.flatMap((x) => x.departures), fetchedAt: Math.min(...parts.map((x) => Date.parse(x.fetchedAt))), error: false };
  } catch {
    app.pinData = { departures: app.pinData?.departures ?? [], fetchedAt: app.pinData?.fetchedAt ?? null, error: true };
  }
  syncPins();
}

const refreshAll = () => { refresh(); refreshPins(); };

function showNode(i) {
  if (!app.candidates.length) return;
  app.index = (i + app.candidates.length) % app.candidates.length;
  const node = current();
  app.expanded.clear();
  store.lastNode = node.id;
  const saved = store.departures(node.id);
  app.data = saved ? { nodeId: node.id, ...saved, live: false } : null;
  render();
  refresh();
  refreshPins();
}

function setPosition(pos, { keepNode = false } = {}) {
  app.position = pos;
  store.position = pos;
  const prev = current();
  app.candidates = nearestNodes(app.nodes, pos.lat, pos.lon, NEAREST);
  const same = keepNode && prev ? app.candidates.findIndex((c) => c.node.id === prev.id) : -1;
  showNode(same >= 0 ? same : 0);
}

function locate() {
  if (!('geolocation' in navigator)) { app.gpsError = 'unsupported'; render(); return; }
  navigator.geolocation.getCurrentPosition(
    (p) => {
      app.gpsError = null;
      const first = !app.position || app.position.manual;
      setPosition({ lat: p.coords.latitude, lon: p.coords.longitude, at: Date.now(), manual: false }, { keepNode: !first });
    },
    (err) => {
      app.gpsError = err.code === err.PERMISSION_DENIED ? 'denied' : 'unavailable';
      if (!app.position) openSearch();
      render();
    },
    { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
  );
}

// ---------- vykreslení ----------

const TYPE_LABEL = { tram: 'Tram', bus: 'Bus', trolleybus: 'Trolejbus', train: 'Vlak', ferry: 'Přívoz', funicular: 'Lanovka', metro: 'Metro' };

function badge(d, mini = false) {
  const metro = d.type === 'metro' ? ` metro-${esc(d.line)}` : '';
  return `<span class="line${mini ? ' mini' : ''} t-${esc(d.type)}${metro}${d.night ? ' night' : ''}">${esc(d.line)}</span>`;
}

// "Tram B → Kobylisy, Nádraží Holešovice +1"; pod tím případné upřesnění sloupku (Tyršův dům, ul. Plzeňská).
function stopTitle(stop, title) {
  const type = stop.t.startsWith('metro') ? `Metro ${stop.t.slice(5)}` : `${TYPE_LABEL[stop.t] ?? ''}${stop.p ? ` ${stop.p}` : ''}`;
  const dirs = stop.d.slice(0, 2).map(esc).join(', ') + (stop.d.length > 2 ? ` +${stop.d.length - 2}` : '');
  const sub = subLabel(stop.n, title);
  return `<b>${esc(type)}</b>${sub ? ` <em class="sub">${esc(sub)}</em>` : ''}${dirs ? ` <span class="dir">→ ${dirs}</span>` : ''}`;
}

const labelOf = (stop, title) => `${title}${stop.p ? ` ${stop.p}` : ''}`;

function regDep(info) {
  const id = `d${app.deps.size}`;
  app.deps.set(id, info);
  return id;
}

const lateHtml = (x) => (x.late ? `<sup class="late">+${x.late}</sup>` : '');

// Každý čas v řádku je tlačítko: klepnutí = detail odjezdu, podržení = připnout.
function timesHtml(row, now, label) {
  return formatTimes(row.times, now).map((x, i) => {
    const cls = `${x.live ? 'live' : 'plan'}${x.canceled ? ' canceled' : ''}`;
    const id = regDep({ ...row.times[i], line: row.line, type: row.type, headsign: row.headsign, night: row.night, label });
    return `<button type="button" class="tm ${cls}${i === 0 ? ' first' : ''}" data-dep="${id}">${x.canceled ? '✕' : x.text}${i === 0 ? lateHtml(x) : ''}</button>`;
  }).join('<i>·</i>');
}

function rowHtml(row, g, now, label) {
  const first = `d${app.deps.size}`; // první čas v řádku se zaregistruje jako další v pořadí
  const times = timesHtml(row, now, label);
  return `<li class="dep${row.favLine ? ' fav' : ''}" data-dep="${first}">
    ${badge(row)}
    <span class="head">${esc(row.headsign)}</span>
    <span class="times">${times}</span>
    <button class="star${row.favLine ? ' on' : ''}" data-fav="line" data-key="${esc(lineKey(g.stop, row.line))}" aria-label="Oblíbená linka ${esc(row.line)} z tohoto nástupiště" aria-pressed="${row.favLine}">${row.favLine ? '★' : '☆'}</button>
  </li>`;
}

function groupHtml(g, title, now) {
  const toggle = g.mode === 'collapsed' || g.expanded || g.more > 0;
  const star = `<button class="star${g.fav ? ' on' : ''}" data-fav="stop" data-key="${esc(g.key)}" aria-label="Všechny linky z tohoto nástupiště" aria-pressed="${g.fav}">${g.fav ? '★' : '☆'}</button>`;
  const head = `<div class="gh${toggle ? ' tog' : ''}" ${toggle ? `data-toggle="${esc(g.key)}"` : ''}>
      <span class="gt">${stopTitle(g.stop, title)}</span>${toggle ? `<span class="chev">${g.expanded ? '⌃' : '⌄'}</span>` : ''}${star}</div>`;
  let body = '';
  if (g.mode === 'collapsed') {
    body = `<div class="summary">${g.summary.length
      ? g.summary.map((r) => `<span class="chip">${badge(r, true)} ${formatTimes(r.times.slice(0, 1), now)[0].text}</span>`).join('')
      : '<span class="muted">nic v příštích 60 min</span>'}</div>`;
  } else if (g.rows.length) {
    body = `<ul>${g.rows.map((r) => rowHtml(r, g, now, labelOf(g.stop, title))).join('')}</ul>`;
  } else {
    body = `<p class="muted none">${g.hasFavLine && !g.fav ? 'Oblíbené linky teď nejedou.' : 'V příštích 60 min nic.'}</p>`;
  }
  const more = g.more > 0 && !g.expanded && g.mode !== 'collapsed' ? `<button class="more" data-toggle="${esc(g.key)}">Další linky (${g.more})</button>` : '';
  return `<section class="group${g.fav || g.hasFavLine ? ' fav' : ''} m-${g.mode}">${head}${body}${more}</section>`;
}

// Prostý seznam: všechny odjezdy z uzlu za sebou podle času, oblíbené zvýrazněné.
function listHtml(rows, now, title) {
  return `<section class="group list"><ul>${rows.map((r) => {
    const x = formatTimes([r], now)[0];
    const id = regDep({ ...r, label: labelOf(r.stop, title) });
    const fav = r.favLine || r.favStop;
    const tag = r.stop.p ? `<small class="pl" title="${esc(r.stop.d.join(', '))}">${esc(r.stop.p)}</small>` : '';
    return `<li class="dep${fav ? ' fav' : ''}" data-dep="${id}">
      ${badge(r)}
      <span class="head">${esc(r.headsign)}${tag}</span>
      <span class="times"><span class="tm ${x.live ? 'live' : 'plan'}${x.canceled ? ' canceled' : ''} first">${x.canceled ? '✕' : x.text}${lateHtml(x)}</span></span>
      <button class="star${r.favLine ? ' on' : ''}" data-fav="line" data-key="${esc(lineKey(r.stop, r.line))}" aria-label="Oblíbená linka ${esc(r.line)} z tohoto nástupiště" aria-pressed="${r.favLine}">${r.favLine ? '★' : '☆'}</button>
    </li>`;
  }).join('')}</ul></section>`;
}

function renderBoard() {
  app.deps.clear();
  const c = app.candidates[app.index];
  const node = c?.node;
  const board = $('board');
  if (!node) {
    board.innerHTML = app.nodes.length
      ? '<p class="empty">Povolte polohu nebo vyhledejte zastávku.</p>'
      : '<p class="empty">Načítám zastávky…</p>';
    return;
  }
  if (!app.data) { board.innerHTML = '<p class="empty">Načítám odjezdy…</p>'; return; }
  if (app.data.error && !app.data.fetchedAt && !app.data.departures.length) {
    board.innerHTML = `<p class="empty">${app.data.error === 'offline' ? 'Jste offline a pro tuto zastávku nejsou uložená data.' : 'Odjezdy se nepodařilo načíst. Zkusím to znovu za chvíli.'}</p>`;
    return;
  }

  const now = Date.now();
  if (store.view === 'list') {
    const rows = flatDepartures(node, app.data.departures, store.favs(), { now, onlyFavs: store.onlyFavs });
    board.innerHTML = rows.length ? listHtml(rows, now, c.name)
      : `<p class="empty">${store.onlyFavs ? 'Žádné oblíbené odjezdy. Vypněte „Jen oblíbené“ nebo přidejte hvězdičku.' : 'V příštích 60 minutách odtud nic neodjíždí.'}</p>`;
    return;
  }
  const groups = groupDepartures(node, app.data.departures, store.favs(), { now, onlyFavs: store.onlyFavs, expanded: app.expanded });
  if (!groups.length) {
    board.innerHTML = '<p class="empty">Na této zastávce nemáte oblíbené. Vypněte „Jen oblíbené“ nebo přidejte hvězdičku.</p>';
    return;
  }
  if (groups.every((g) => g.empty)) {
    board.innerHTML = '<p class="empty">V příštích 60 minutách odtud nic neodjíždí.</p>';
    return;
  }
  board.innerHTML = groups.map((g) => groupHtml(g, c.name, now)).join('');
}

function renderStatus() {
  const d = app.data;
  let text = '';
  if (app.loading) text = 'aktualizuji…';
  else if (d?.error === 'offline') text = `offline · data ${d.fetchedAt ? `z ${clock(d.fetchedAt)} (${age(d.fetchedAt)})` : 'nejsou'}`;
  else if (d?.error) text = `chyba spojení · data ${d.fetchedAt ? `z ${clock(d.fetchedAt)}` : 'nejsou'}`;
  else if (d?.fetchedAt) text = `aktualizováno ${clock(d.fetchedAt)}`;
  $('status').textContent = text;
  $('status').className = d?.error ? 'warn' : '';
}

function render() {
  const c = app.candidates[app.index];
  $('name').textContent = c ? c.name : 'Odjezdy';
  $('meta').textContent = c
    ? [c.node.m, formatDistance(c.dist), app.position?.manual ? 'vybráno ručně' : null].filter(Boolean).join(' · ')
    : '';
  $('prev').disabled = $('next').disabled = app.candidates.length < 2;
  $('dots').innerHTML = app.candidates.map((x, i) =>
    `<button class="dot${i === app.index ? ' on' : ''}" data-i="${i}" aria-label="${i + 1}. nejbližší: ${esc(x.name)}"></button>`).join('');
  $('only-favs').setAttribute('aria-pressed', store.onlyFavs);
  $('view-btn').textContent = store.view === 'list' ? '▦ Po směrech' : '☰ Seznam';
  const saved = c ? store.places.some((p) => p.id === c.node.id) : false;
  $('place-btn').setAttribute('aria-pressed', saved);
  $('place-btn').textContent = saved ? '★ Uložené místo' : '☆ Uložit místo';
  $('place-btn').disabled = !c;
  const places = store.places;
  $('places').hidden = !places.length;
  $('places').innerHTML = places.map((p, i) =>
    `<button class="place${c && c.node.id === p.id ? ' on' : ''}" data-place="${i}">★ ${esc(p.name)}</button>`).join('');

  const notice = $('notice');
  const gps = { denied: 'Poloha je zakázaná – vyhledejte zastávku ručně.', unavailable: 'Polohu se nepodařilo zjistit.', unsupported: 'Prohlížeč neumí zjistit polohu.' }[app.gpsError];
  notice.hidden = !gps;
  notice.textContent = gps ?? '';

  renderBoard();
  renderPins();
  renderStatus();
}

// ---------- připnuté spoje ----------

function pinSource(pin) {
  const node = current();
  if (node && app.data?.nodeId === node.id && node.s.some((x) => x.g.includes(pin.stopId))) return app.data;
  return app.pinData;
}

function pinState(pin, now = Date.now()) {
  const src = pinSource(pin);
  const fresh = Boolean(src && !src.error && src.fetchedAt && now - src.fetchedAt < 120_000);
  return { ...pinStatus(pin, src?.departures ?? [], { now, fresh }), fetchedAt: src?.fetchedAt ?? null };
}

// Zahodí odjeté spoje a pamatuje si poslední známý čas odjezdu; volá se po každém stažení dat a každou vteřinu.
function syncPins() {
  const now = Date.now();
  for (const pin of store.pins) {
    const st = pinState(pin, now);
    if (st.state === 'done') store.removePin(pin.id);
    else if (st.state === 'ok' && st.t !== pin.lastT) store.updatePin(pin.id, { lastT: st.t });
  }
  renderPins();
}

function renderPins() {
  const pins = store.pins;
  const el = $('pins');
  el.hidden = !pins.length;
  if (!pins.length) { el.innerHTML = ''; return; }
  const now = Date.now();
  el.innerHTML = pins.map((p) => ({ p, st: pinState(p, now) })).sort((a, b) => (a.st.t ?? Infinity) - (b.st.t ?? Infinity)).map(({ p, st }) => {
    let main = '';
    let note = '';
    if (st.state === 'ok') {
      main = `<span class="${st.realtime ? 'live' : 'plan'}">${countdownExact(st.t, now)}</span>`;
      const late = st.realtime && st.delay >= 60 ? `<sup class="late">+${Math.round(st.delay / 60)}</sup>` : '';
      note = `${clock(st.t)}${late}${st.realtime ? '' : ' · podle řádu'}`;
    } else if (st.state === 'canceled') {
      main = '<span class="bad">zrušeno</span>';
      note = `mělo odjet ${clock(st.t)}`;
    } else if (st.state === 'missing') {
      main = '<span class="bad">zmizel z tabule</span>';
      note = `mělo odjet ${clock(st.t)} · ověřte u dopravce`;
    } else {
      main = `<span class="plan">${countdownExact(st.t, now)}?</span>`;
      note = `bez spojení${st.fetchedAt ? ` · data z ${clock(st.fetchedAt)}` : ''}`;
    }
    return `<div class="pin ${st.state}">
      ${badge(p)}
      <span class="pt"><b>${esc(p.headsign)}</b><small>z ${esc(p.label)} · ${note}</small></span>
      <span class="pc">${main}</span>
      <button class="unpin" data-unpin="${esc(p.id)}" aria-label="Odepnout spoj ${esc(p.line)} ${esc(p.headsign)}">✕</button>
    </div>`;
  }).join('');
}

function pinDeparture(info) {
  if (info.t < Date.now() - 30_000) return;
  const pin = makePin(info);
  if (store.pins.some((p) => p.id === pin.id)) { flash('Tenhle spoj už je připnutý.'); return; }
  store.addPin(pin);
  navigator.vibrate?.(15);
  flash(`Připnuto: ${info.line} ${info.headsign}. Zahodí se po odjezdu.`);
  syncPins();
  refreshPins();
}

// ---------- detail odjezdu ----------

function openSheet(info) {
  const now = Date.now();
  const pinned = store.pins.some((p) => p.id === pinId(info));
  const sched = Date.parse(info.scheduled);
  let actual;
  if (info.canceled) actual = '<b class="bad">zrušeno</b>';
  else if (info.realtime) {
    const late = info.delay >= 60 ? `zpoždění ${Math.round(info.delay / 60)} min` : 'bez zpoždění';
    actual = `<b>${clock(info.t)}</b> (${late}) · živě`;
  } else actual = 'bez živých dat, platí jízdní řád';
  $('sheet-body').innerHTML = `
    <div class="sh-head">${badge(info)} <b>${esc(info.headsign)}</b></div>
    <dl>
      <dt>Z</dt><dd>${esc(info.label)}</dd>
      <dt>Podle jízdního řádu</dt><dd>${clock(sched)}</dd>
      <dt>Skutečně</dt><dd>${actual}</dd>
      ${info.canceled ? '' : `<dt>Odjezd</dt><dd>${countdownExact(info.t, now)}</dd>`}
    </dl>
    <div class="sh-actions">
      <button class="primary" data-sheet="${pinned ? 'unpin' : 'pin'}">${pinned ? 'Odepnout' : '📌 Připnout'}</button>
      <button data-sheet="close">Zavřít</button>
    </div>`;
  app.sheet = info;
  $('sheet').hidden = false;
}

function closeSheet() { $('sheet').hidden = true; app.sheet = null; }

$('sheet').addEventListener('click', (e) => {
  if (e.target === $('sheet')) { closeSheet(); return; }
  const act = e.target.closest('[data-sheet]')?.dataset.sheet;
  if (!act) return;
  const info = app.sheet;
  closeSheet();
  if (act === 'pin' && info) pinDeparture(info);
  if (act === 'unpin' && info) { store.removePin(pinId(info)); syncPins(); refreshPins(); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

$('pins').addEventListener('click', (e) => {
  const id = e.target.closest('[data-unpin]')?.dataset.unpin;
  if (!id) return;
  store.removePin(id);
  syncPins();
  refreshPins();
});

// ---------- hledání ----------

function openSearch(open = true) {
  $('search').hidden = !open;
  $('search-btn').setAttribute('aria-expanded', open);
  if (open) $('q').focus();
}

let hits = [];
$('q').addEventListener('input', () => {
  hits = searchNodes(app.nodes, $('q').value);
  $('results').innerHTML = hits.map((h, i) => {
    const other = (h.node.x ?? []).map((p) => p[2]).filter((n) => n !== h.name);
    return `<li><button data-hit="${i}">${esc(h.name)}${h.node.m ? ` <small>${esc(h.node.m)}</small>` : ''}${other.length ? ` <small>${other.slice(0, 2).map(esc).join(', ')}${other.length > 2 ? ' …' : ''}</small>` : ''}</button></li>`;
  }).join('');
});
$('q').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('results').querySelector('button')?.click();
});
$('results').addEventListener('click', (e) => {
  const hit = hits[Number(e.target.closest('[data-hit]')?.dataset.hit)];
  if (!hit) return;
  openSearch(false);
  $('q').value = '';
  $('results').innerHTML = '';
  setPosition({ lat: hit.lat, lon: hit.lon, at: Date.now(), manual: true });
});

// ---------- záloha oblíbených ----------

let toastTimer = 0;
function flash(message) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 6000);
}

// Na telefonu přes systémové „Sdílet“ (uložit do Souborů, poslat si), jinak běžné stažení souboru.
$('backup-btn').addEventListener('click', async () => {
  const name = backupFileName();
  const file = new File([JSON.stringify(store.exportBackup(), null, 2)], name, { type: 'application/json' });
  try {
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Záloha oblíbených' });
      flash('Záloha připravena.');
      return;
    }
  } catch (err) {
    if (err?.name === 'AbortError') return; // zavřel okno sdílení
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  flash(`Záloha stažena: ${name}`);
});

$('restore-btn').addEventListener('click', () => $('restore-file').click());
$('restore-file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const result = store.importBackup(await file.text());
  if (!result.ok) { flash(result.error); return; }
  const { stops, lines, places } = result.added;
  flash(stops + lines + places ? `Obnoveno: ${lines} linek, ${stops} směrů, ${places} míst přidáno.` : 'Záloha obnovena, nic nového k přidání.');
  render();
});

// ---------- instalace na plochu ----------

let installEvent = null; // událost beforeinstallprompt (Android / Chromium), jen po ní jde ukázat systémový dialog
let installForced = false;
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function renderInstall() {
  const kind = installHint({
    standalone: standalone(), ios: isIos(navigator.userAgent, navigator.platform, navigator.maxTouchPoints),
    canPrompt: Boolean(installEvent), dismissedAt: store.installDismissedAt, forced: installForced,
  });
  $('install-link').hidden = standalone();
  const el = $('install');
  el.hidden = !kind;
  if (!kind) { el.innerHTML = ''; return; }
  const close = (label) => `<button data-install="dismiss">${label}</button>`;
  if (kind === 'prompt') {
    el.innerHTML = `<b>Nainstalovat aplikaci</b><p>Spustíte ji z plochy jako běžnou aplikaci, bez prohlížeče.</p>
      <div class="row"><button class="primary" data-install="go">Nainstalovat</button>${close('Později')}</div>`;
  } else if (kind === 'ios') {
    el.innerHTML = `<b>Přidat na plochu</b>
      <p>Klepněte na <span class="ico">Sdílet</span> (čtvereček se šipkou) a zvolte <span class="ico">Přidat na plochu</span>.
      Oblíbené nastavené tady se do aplikace z plochy nemusí přenést samy: použijte dole Zálohovat a pak Obnovit ze zálohy.</p>
      <div class="row">${close('Rozumím')}</div>`;
  } else {
    el.innerHTML = `<b>Přidat na plochu</b>
      <p>V nabídce prohlížeče zvolte „Instalovat aplikaci“ nebo „Přidat na plochu“.</p><div class="row">${close('Zavřít')}</div>`;
  }
}

window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; renderInstall(); });
window.addEventListener('appinstalled', () => { installEvent = null; installForced = false; flash('Aplikace je nainstalovaná.'); renderInstall(); });

$('install-link').addEventListener('click', () => { installForced = true; renderInstall(); });
$('install').addEventListener('click', async (e) => {
  const act = e.target.closest('[data-install]')?.dataset.install;
  if (act === 'dismiss') { store.installDismissedAt = Date.now(); installForced = false; renderInstall(); }
  if (act === 'go' && installEvent) {
    installEvent.prompt();
    await installEvent.userChoice.catch(() => {});
    installEvent = null; // událost jde použít jen jednou
    renderInstall();
  }
});

// ---------- ovládání ----------

$('search-btn').addEventListener('click', () => openSearch($('search').hidden));
$('locate').addEventListener('click', locate);
$('reload').addEventListener('click', refreshAll);
$('prev').addEventListener('click', () => showNode(app.index - 1));
$('next').addEventListener('click', () => showNode(app.index + 1));
$('only-favs').addEventListener('click', () => { store.onlyFavs = !store.onlyFavs; render(); });
$('view-btn').addEventListener('click', () => { store.view = store.view === 'list' ? 'groups' : 'list'; render(); });
$('place-btn').addEventListener('click', () => {
  const c = app.candidates[app.index];
  if (!c) return;
  store.togglePlace(placeOf(c.node, c.name));
  render();
});
$('places').addEventListener('click', (e) => {
  const place = store.places[Number(e.target.closest('[data-place]')?.dataset.place)];
  if (place) setPosition({ lat: place.lat, lon: place.lon, at: Date.now(), manual: true });
});
$('dots').addEventListener('click', (e) => {
  const i = e.target.closest('[data-i]')?.dataset.i;
  if (i !== undefined) showNode(Number(i));
});
let pressTimer = 0;
let pressed = false; // podržení právě připnulo, následný click nemá otevřít detail
let pressStart = null;
const noPress = '[data-fav],[data-toggle],.more';

$('board').addEventListener('pointerdown', (e) => {
  const el = e.target.closest('[data-dep]');
  if (!el || e.target.closest(noPress)) return;
  pressed = false;
  pressStart = { x: e.clientX, y: e.clientY };
  clearTimeout(pressTimer);
  const info = app.deps.get(el.dataset.dep); // hned: překreslení by za 450 ms mohlo ID přepsat
  if (!info) return;
  pressTimer = setTimeout(() => { pressed = true; pinDeparture(info); }, 450);
});
const cancelPress = () => clearTimeout(pressTimer);
$('board').addEventListener('pointerup', cancelPress);
$('board').addEventListener('pointercancel', cancelPress);
$('board').addEventListener('pointermove', (e) => {
  if (pressStart && Math.hypot(e.clientX - pressStart.x, e.clientY - pressStart.y) > 10) cancelPress();
});
$('board').addEventListener('contextmenu', (e) => e.preventDefault()); // Android: podržení jinak otevře nabídku

$('board').addEventListener('click', (e) => {
  const b = e.target.closest('[data-fav]');
  if (b) {
    store.toggleFav(b.dataset.fav, b.dataset.key);
    renderBoard();
    return;
  }
  const t = e.target.closest('[data-toggle]');
  if (t) {
    const key = t.dataset.toggle;
    app.expanded.has(key) ? app.expanded.delete(key) : app.expanded.add(key);
    renderBoard();
    return;
  }
  if (pressed) { pressed = false; return; }
  const info = app.deps.get(e.target.closest('[data-dep]')?.dataset.dep);
  if (info) openSheet(info);
});
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input')) return;
  if (e.key === 'ArrowLeft') showNode(app.index - 1);
  if (e.key === 'ArrowRight') showNode(app.index + 1);
});

// Swipe vlevo/vpravo přepíná zastávky.
let touch = null;
$('board').addEventListener('touchstart', (e) => { touch = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }, { passive: true });
$('board').addEventListener('touchend', (e) => {
  if (!touch) return;
  const dx = e.changedTouches[0].clientX - touch.x;
  const dy = e.changedTouches[0].clientY - touch.y;
  touch = null;
  if (Math.abs(dx) > 60 && Math.abs(dx) > 1.5 * Math.abs(dy)) showNode(app.index + (dx < 0 ? 1 : -1));
});

// Obnovení jen při otevřené aplikaci; po návratu hned obnovit a znovu zjistit polohu.
setInterval(() => { if (document.visibilityState === 'visible') refreshAll(); }, REFRESH_MS);
setInterval(() => { if (document.visibilityState === 'visible' && store.pins.length) syncPins(); }, 1000); // odpočet připnutého spoje
setInterval(() => { if (document.visibilityState === 'visible') { renderBoard(); renderStatus(); } }, 10_000);
let hiddenAt = 0;
const MANUAL_KEEP_MS = 10 * 60_000; // ručně vybrané místo platí i po krátkém odskoku z aplikace
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') { hiddenAt = Date.now(); return; }
  if (app.position?.manual && hiddenAt && Date.now() - hiddenAt > MANUAL_KEEP_MS) app.position = { ...app.position, manual: false };
  if (app.position && !app.position.manual) locate();
  refreshAll();
});
window.addEventListener('online', refreshAll);

// ---------- start ----------

(async () => {
  render();
  renderInstall();
  try {
    await loadStops();
  } catch {
    $('board').innerHTML = '<p class="empty">Seznam zastávek se nepodařilo načíst. Zkontrolujte připojení.</p>';
    return;
  }
  if (app.position) {
    // Hned ukázat poslední známé místo, GPS ho pak upřesní.
    app.candidates = nearestNodes(app.nodes, app.position.lat, app.position.lon, NEAREST);
    const last = app.candidates.findIndex((c) => c.node.id === store.lastNode);
    showNode(Math.max(last, 0));
  } else {
    render();
  }
  if (!app.position?.manual) locate();
  refreshPins();
})();

// Požádat prohlížeč, aby oblíbené neodklízel při nedostatku místa (Safari to nemusí umět, nevadí).
navigator.storage?.persist?.().catch(() => {});

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
