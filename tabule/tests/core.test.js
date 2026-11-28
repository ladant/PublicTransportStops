import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  distance, nearestNodes, normalize, searchNodes, groupDepartures, formatTimes, subLabel, age, formatDistance, stopBatches,
  lineKey, stopKey, nodeHasFavs, flatDepartures, placeOf, makePin, pinId, pinStatus, countdownExact,
} from '../web/src/core.js';

const st = (id, p, t, d, n) => ({ g: [id], p, t, d, ...(n ? { n } : {}) });
// Bulovka: A = do centra (Braník/Spořilov), B = ven (Kobylisy), C = bus
const bulovka = {
  id: 54, n: 'Bulovka', lat: 50.1166, lon: 14.4678,
  s: [st('U54Z1P', 'A', 'tram', ['Nádraží Braník', 'Spořilov']), st('U54Z2P', 'B', 'tram', ['Kobylisy', 'Vozovna Kobylisy']), st('U54Z3P', 'C', 'bus', ['Černý Most'])],
};
// Hellichova: jedno místo, dva názvy podle strany
const hellichova = {
  id: 138, n: 'Pražské Jezulátko', o: ['Tyršův dům'], lat: 50.0857, lon: 14.4042,
  x: [[50.0857, 14.4042, 'Pražské Jezulátko'], [50.0842, 14.4045, 'Tyršův dům']],
  s: [st('U138Z1P', 'A', 'tram', ['Nádraží Hostivař'], 'Pražské Jezulátko'), st('U138Z2P', 'B', 'tram', ['Bílá Hora'], 'Tyršův dům')],
};
const nodes = [
  bulovka, hellichova,
  { id: 1, n: 'Na Knížecí', lat: 50.0676, lon: 14.4031, s: [] },
  { id: 3, n: 'Malostranské náměstí', lat: 50.0880, lon: 14.4040, s: [] },
  { id: 4, n: 'Náves', m: 'Lety', lat: 49.9, lon: 14.25, s: [] },
];

test('nejbližší uzel se jménem podle strany (Hellichova)', () => {
  assert.ok(Math.abs(distance(50, 14, 50.001, 14) - 111.2) < 0.5);
  const north = nearestNodes(nodes, 50.0856, 14.4042, 1)[0];
  assert.equal(north.node.id, 138);
  assert.equal(north.name, 'Pražské Jezulátko');
  const south = nearestNodes(nodes, 50.0843, 14.4045, 1)[0];
  assert.equal(south.node.id, 138);
  assert.equal(south.name, 'Tyršův dům');
  assert.ok(south.dist < 30);
});

test('hledání bez diakritiky, i podle dalšího názvu uzlu a obce', () => {
  assert.equal(normalize('Malostranské  Náměstí!'), 'malostranske namesti');
  assert.deepEqual(searchNodes(nodes, 'namesti').map((h) => h.node.id), [3]);
  assert.deepEqual(searchNodes(nodes, 'lety').map((h) => h.node.id), [4]);
  assert.deepEqual(searchNodes(nodes, '  '), []);
  // uzel s víc názvy: najde se podle kteréhokoli a výsledek nese souřadnice té části
  const [tyrs] = searchNodes(nodes, 'tyrsuv');
  assert.deepEqual([tyrs.node.id, tyrs.name, tyrs.lat, tyrs.lon], [138, 'Tyršův dům', 50.0842, 14.4045]);
  const [jez] = searchNodes(nodes, 'jezulatko');
  assert.deepEqual([jez.name, jez.lat], ['Pražské Jezulátko', 50.0857]);
  assert.equal(nearestNodes(nodes, tyrs.lat, tyrs.lon, 1)[0].name, 'Tyršův dům', 'špendlík u hledané části dá její název v záhlaví');
});

test('subLabel: upřesnění sloupku pod názvem v záhlaví', () => {
  assert.equal(subLabel('Anděl (ul. Plzeňská)', 'Anděl'), 'ul. Plzeňská');
  assert.equal(subLabel('Anděl', 'Anděl'), '');
  assert.equal(subLabel('Tyršův dům', 'Pražské Jezulátko'), 'Tyršův dům');
  assert.equal(subLabel('Vinohradská - východ', 'Želivského'), 'Vinohradská - východ');
  assert.equal(subLabel(undefined, 'Anděl'), '');
});

const now = Date.parse('2026-11-28T12:00:00+01:00');
const at = (min) => new Date(now + min * 60_000).toISOString();
const dep = (stop, line, min, headsign, extra = {}) => ({ stop, line, type: 'tram', headsign, scheduled: at(min), predicted: null, realtime: false, canceled: false, ...extra });
const deps = [
  // sloupek A (do centra): 3 a 24, linka 3 jede i krácená (jiný cíl)
  dep('U54Z1P', '3', 4, 'Nádraží Braník'), dep('U54Z1P', '3', 12, 'Nádraží Braník', { predicted: at(14), realtime: true, delay: 120 }),
  dep('U54Z1P', '3', 20, 'Nádraží Braník'), dep('U54Z1P', '3', 30, 'Nádraží Braník'), dep('U54Z1P', '3', 40, 'Nádraží Braník'),
  dep('U54Z1P', '3', 6, 'Sídliště Barrandov'), // výluková varianta, stejné číslo
  dep('U54Z1P', '24', 7, 'Spořilov'), dep('U54Z1P', '24', 17, 'Spořilov'),
  dep('U54Z1P', '30', 3, 'Spojovací'),
  // sloupek B (ven): 3 a 24 také jezdí
  dep('U54Z2P', '3', 2, 'Kobylisy'), dep('U54Z2P', '24', 5, 'Vozovna Kobylisy'),
  dep('U54Z2P', '30', 8, 'Sídliště Ďáblice'),
  dep('U54Z3P', '201', 1, 'Černý Most', { type: 'bus' }),
  dep('U54Z1P', '3', -5, 'Nádraží Braník'), // už odjel
  dep('U999', '1', 1, 'cizí'),
];
const noFavs = { stops: new Set(), lines: new Set() };
// Ráno do centra: 3 a 24 ze sloupku A. Sloupek B (ven) není oblíbený.
const toCenter = { stops: new Set(), lines: new Set([lineKey(bulovka.s[0], '3'), lineKey(bulovka.s[0], '24')]) };

test('řádky: stejná linka a cíl = jeden řádek s několika časy, výluková varianta zvlášť', () => {
  const g = groupDepartures(bulovka, deps, noFavs, { now });
  const a = g.find((x) => x.key === 'U54Z1P');
  const braník = a.rows.find((r) => r.line === '3' && r.headsign === 'Nádraží Braník');
  assert.deepEqual(braník.times.map((t) => Math.round((t.t - now) / 60_000)), [4, 14, 20], 'nejvýš 3 časy, odjetý pryč, živý čas');
  assert.equal(braník.times[1].realtime, true);
  assert.ok(a.rows.some((r) => r.line === '3' && r.headsign === 'Sídliště Barrandov'));
  assert.ok(!a.rows.some((r) => r.headsign === 'cizí'));
});

test('oblíbené platí jen pro sloupek: linka 3 ve směru do centra se nepřenese na směr ven', () => {
  assert.equal(nodeHasFavs(bulovka, toCenter), true);
  const g = groupDepartures(bulovka, deps, toCenter, { now });
  assert.deepEqual(g.map((x) => x.key), ['U54Z1P', 'U54Z3P', 'U54Z2P'], 'sloupek s oblíbenými první, ostatní podle odjezdu');

  const a = g[0];
  assert.equal(a.mode, 'favs');
  assert.deepEqual(a.rows.map((r) => `${r.line}>${r.headsign}`).sort(), ['24>Spořilov', '3>Nádraží Braník', '3>Sídliště Barrandov'], 'jen 3 a 24, včetně výlukové 3');
  assert.ok(a.rows.every((r) => r.favLine));
  assert.equal(a.rows.find((r) => r.headsign === 'Nádraží Braník').times.length, 3, 'nejvýš 3 časy na řádek');
  assert.equal(a.more, 1, 'linka 30 je pod "+ dalších"');

  const b = g[2];
  assert.equal(b.key, 'U54Z2P');
  assert.equal(b.mode, 'collapsed', 'směr ven je sbalený');
  assert.equal(b.rows.length, 0);
  assert.ok(b.summary.every((r) => !r.favLine), 'linka 3 ve směru ven není oblíbená');
  assert.deepEqual(b.summary.map((r) => r.line), ['3', '24', '30']);
  assert.equal(g[1].mode, 'collapsed');
});

test('oblíbené v obou směrech: oba nahoře, řazení podle nejbližšího oblíbeného odjezdu', () => {
  const both = { stops: new Set(), lines: new Set([lineKey(bulovka.s[0], '3'), lineKey(bulovka.s[1], '3')]) };
  const g = groupDepartures(bulovka, deps, both, { now });
  assert.deepEqual(g.map((x) => x.key), ['U54Z2P', 'U54Z1P', 'U54Z3P'], 'linka 3 ven jede za 2 min, do centra za 4');
  assert.deepEqual(g.map((x) => x.mode), ['favs', 'favs', 'collapsed']);
});

test('oblíbený sloupek (hvězdička u směru) ukáže všechny linky; rozbalení sbaleného', () => {
  const stopFav = { stops: new Set(['U54Z2P']), lines: new Set() };
  const g = groupDepartures(bulovka, deps, stopFav, { now });
  assert.equal(g[0].key, 'U54Z2P');
  assert.equal(g[0].mode, 'full');
  assert.deepEqual(g[0].rows.map((r) => r.line), ['3', '24', '30']);
  assert.equal(g[1].mode, 'collapsed');
  const open = groupDepartures(bulovka, deps, stopFav, { now, expanded: new Set(['U54Z1P']) });
  assert.equal(open.find((x) => x.key === 'U54Z1P').mode, 'full');
  assert.equal(open.find((x) => x.key === 'U54Z1P').rows.length, 4);
});

test('bez oblíbených: všechny sloupky rozbalené, dlouhé sloupky oříznuté', () => {
  const g = groupDepartures(bulovka, deps, noFavs, { now });
  assert.ok(g.every((x) => x.mode === 'full'));
  assert.deepEqual(g.map((x) => x.key), ['U54Z3P', 'U54Z2P', 'U54Z1P'], 'podle nejbližšího odjezdu');
  const many = Array.from({ length: 8 }, (_, i) => dep('U54Z3P', String(100 + i), i + 1, `Cíl ${i}`));
  const c = groupDepartures(bulovka, many, noFavs, { now }).find((x) => x.key === 'U54Z3P');
  assert.equal(c.rows.length, 5);
  assert.equal(c.more, 3);
});

test('jen oblíbené: sloupky bez oblíbených zmizí, u oblíbené linky jen ona', () => {
  const g = groupDepartures(bulovka, deps, toCenter, { now, onlyFavs: true });
  assert.deepEqual(g.map((x) => x.key), ['U54Z1P']);
  assert.ok(g[0].rows.every((r) => r.favLine));
  assert.deepEqual(groupDepartures(bulovka, deps, noFavs, { now, onlyFavs: true }), []);
});

test('prázdný oblíbený sloupek zůstane', () => {
  const g = groupDepartures(bulovka, [], toCenter, { now });
  assert.equal(g.length, 3);
  assert.ok(g.every((x) => x.empty));
  assert.equal(g[0].rows.length, 0);
});

test('formatTimes: minuty, "teď", hodina odjezdu za víc než hodinu, zpoždění', () => {
  const t = (min, extra = {}) => ({ t: now + min * 60_000 + 5_000, realtime: false, delay: null, canceled: false, ...extra });
  const f = formatTimes([t(0), t(9), t(17, { realtime: true, delay: 150 })], now);
  assert.deepEqual(f.map((x) => x.text), ['teď', '9', '17']);
  assert.equal(f[2].late, 3);
  assert.equal(formatTimes([t(3), t(15)], now)[0].text, '3 min');
  assert.equal(formatTimes([t(75)], now)[0].text, '13:15');
});

test('stáří dat, vzdálenost, dávky ID', () => {
  assert.equal(age(now - 10_000, now), 'právě teď');
  assert.equal(age(now - 7 * 60_000, now), 'před 7 min');
  assert.equal(formatDistance(137), '140 m');
  assert.equal(formatDistance(1530), '1,5 km');
  assert.deepEqual(stopBatches(hellichova), [['U138Z1P', 'U138Z2P']]);
  assert.deepEqual(stopBatches(bulovka, 2).map((b) => b.length), [2, 1]);
  assert.equal(stopKey(bulovka.s[1]), 'U54Z2P');
});

test('prostý seznam: všechny odjezdy za sebou podle času, oblíbené jen zvýrazněné', () => {
  const rows = flatDepartures(bulovka, deps, toCenter, { now });
  assert.equal(rows.length, 13, 'každý odjezd zvlášť, bez slučování');
  const mins = rows.map((r) => r.t);
  assert.deepEqual(mins, [...mins].sort((a, b) => a - b), 'seřazeno podle času');
  assert.ok(rows.some((r) => !r.favLine && !r.favStop), 'neoblíbené tam jsou také');
  const fav = rows.filter((r) => r.favLine);
  assert.ok(fav.length > 0 && fav.every((r) => r.key === 'U54Z1P' && ['3', '24'].includes(r.line)), 'zvýrazněná jen 3 a 24 ze sloupku A');
  assert.ok(!rows.some((r) => r.headsign === 'cizí'));
  assert.ok(rows.every((r) => r.t >= now - 30_000), 'odjeté pryč');

  const onlyFav = flatDepartures(bulovka, deps, toCenter, { now, onlyFavs: true });
  assert.ok(onlyFav.length && onlyFav.every((r) => r.favLine));
  const stopFav = flatDepartures(bulovka, deps, { stops: new Set(['U54Z2P']), lines: new Set() }, { now, onlyFavs: true });
  assert.ok(stopFav.every((r) => r.key === 'U54Z2P' && r.favStop && !r.favLine));
  assert.equal(flatDepartures(bulovka, deps, noFavs, { now, limit: 5 }).length, 5);
});

test('uložené místo si pamatuje část uzlu, ke které se přepíná', () => {
  assert.deepEqual(placeOf(hellichova, 'Tyršův dům'), { id: 138, name: 'Tyršův dům', lat: 50.0842, lon: 14.4045 });
  assert.deepEqual(placeOf(bulovka, 'Bulovka'), { id: 54, name: 'Bulovka', lat: 50.1166, lon: 14.4678 });
  const p = placeOf(hellichova, 'Tyršův dům');
  assert.equal(nearestNodes(nodes, p.lat, p.lon, 1)[0].name, 'Tyršův dům');
});

// ---- připnuté spoje ----
const tripDep = (min, extra = {}) => ({ stop: 'U54Z1P', line: '24', type: 'tram', headsign: 'Spořilov', trip: '24_9985_261128', scheduled: at(min), predicted: null, delay: null, realtime: false, canceled: false, ...extra });
const infoOf = (d) => ({ stopId: d.stop, trip: d.trip, line: d.line, type: d.type, headsign: d.headsign, label: 'Bulovka A', scheduled: d.scheduled, t: Date.parse(d.predicted ?? d.scheduled) });
const pin24 = makePin(infoOf(tripDep(10, { predicted: at(12), delay: 120, realtime: true })));

test('připnutý spoj: ID podle sloupku a ID spoje, bez ID podle linky, cíle a času', () => {
  assert.equal(pin24.id, 'U54Z1P|24_9985_261128');
  assert.equal(pin24.lastT, now + 12 * 60_000);
  assert.equal(pinId({ stop: 'S', line: '3', headsign: 'X', scheduled: 'T' }), 'S|3>X@T');
  assert.equal(pinId(infoOf(tripDep(1))), pinId({ stopId: 'U54Z1P', trip: '24_9985_261128' }));
});

test('pinStatus: jede, zpoždění se sleduje, odpočet jde k předpovězenému času', () => {
  const st = pinStatus(pin24, [tripDep(5, { trip: 'dřívější' }), tripDep(9, { trip: 'jiný' }), tripDep(10, { predicted: at(14), delay: 240, realtime: true })], { now });
  assert.equal(st.state, 'ok');
  assert.equal(st.t, now + 14 * 60_000, 'skutečný odjezd, ne jízdní řád');
  assert.equal(st.delay, 240);
  assert.equal(st.scheduled, now + 10 * 60_000);
});

test('pinStatus: zrušený spoj zůstane 10 minut po plánovaném čase, pak se zahodí', () => {
  const dep = tripDep(10, { canceled: true });
  assert.equal(pinStatus(pin24, [dep], { now }).state, 'canceled');
  assert.equal(pinStatus(pin24, [dep], { now: now + 15 * 60_000 }).state, 'canceled');
  assert.equal(pinStatus(pin24, [dep], { now: now + 21 * 60_000 }).state, 'done');
});

test('pinStatus: odjel / zmizel z tabule / bez spojení', () => {
  assert.equal(pinStatus(pin24, [], { now: now + 12 * 60_000 }).state, 'done', 'v čase odjezdu z tabule zmizí = odjel');
  assert.equal(pinStatus(pin24, [tripDep(-2, { predicted: at(-3), realtime: true })], { now: now + 13 * 60_000 }).state, 'done');
  const ok = pinStatus(pin24, [tripDep(10, { predicted: at(12), delay: 120, realtime: true })], { now: now + 12 * 60_000 + 10_000 });
  assert.deepEqual([ok.state, countdownExact(ok.t, now + 12 * 60_000 + 10_000)], ['ok', 'odjíždí'], 'pár vteřin po nule ještě "odjíždí"');
  assert.equal(pinStatus(pin24, [tripDep(10, { predicted: at(12), delay: 120, realtime: true })], { now: now + 12 * 60_000 + 25_000 }).state, 'done', 'po 20 s od nuly pryč');
  const missing = pinStatus(pin24, [tripDep(30, { trip: 'jiný' })], { now: now + 2 * 60_000 });
  assert.equal(missing.state, 'missing', 'dlouho před odjezdem zmizel: zrušen nebo vypadl z dat');
  assert.equal(missing.t, now + 12 * 60_000);
  const stale = pinStatus(pin24, [], { now, fresh: false });
  assert.deepEqual([stale.state, stale.t], ['stale', now + 12 * 60_000], 'bez čerstvých dat se ukáže naposledy známý čas');
  assert.equal(pinStatus(pin24, [], { now: now + 20 * 60_000, fresh: false }).state, 'done', 'a po dlouhé době se zahodí i bez dat');
});

test('pinStatus: bez ID spoje se spoj pozná podle linky, cíle a plánovaného času', () => {
  const d = tripDep(10, { trip: null });
  const pin = makePin(infoOf(d));
  assert.equal(pinStatus(pin, [d], { now }).state, 'ok');
  assert.equal(pinStatus(pin, [{ ...d, scheduled: at(20) }], { now: now + 2 * 60_000 }).state, 'missing');
});

test('odpočet připnutého spoje: minuty, pod dvě minuty m:ss, odjíždí', () => {
  assert.equal(countdownExact(now + 12 * 60_000 + 5_000, now), 'za 12 min');
  assert.equal(countdownExact(now + 83_000, now), '1:23');
  assert.equal(countdownExact(now + 9_000, now), '0:09');
  assert.equal(countdownExact(now - 1000, now), 'odjíždí');
});

test('řádky nesou ID spoje a plánovaný čas (kvůli připnutí)', () => {
  const g = groupDepartures(bulovka, [dep('U54Z1P', '24', 6, 'Spořilov', { trip: '24_1', scheduled: at(6) })], noFavs, { now });
  assert.equal(g.find((x) => x.key === 'U54Z1P').rows[0].times[0].trip, '24_1');
  assert.equal(g.find((x) => x.key === 'U54Z1P').rows[0].times[0].stopId, 'U54Z1P');
  const rows = flatDepartures(bulovka, [dep('U54Z1P', '24', 6, 'Spořilov', { trip: '24_1' })], noFavs, { now });
  assert.deepEqual([rows[0].trip, rows[0].stopId], ['24_1', 'U54Z1P']);
});
