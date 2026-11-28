import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizePid, pidAdapter } from '../proxy/adapters/pid.js';
import { mockAdapter } from '../proxy/adapters/mock.js';
import { createHandler } from '../proxy/handler.js';
import { createCache } from '../proxy/cache.js';
import { UpstreamError } from '../proxy/format.js';

const golemio = JSON.parse(readFileSync(new URL('./fixtures/golemio-departures.json', import.meta.url)));

test('normalizePid: sjednocený formát, živě vs. podle řádu, odřeknuté', () => {
  const d = normalizePid(golemio);
  assert.equal(d.length, 3, 'odjezd bez času vypadne');
  assert.deepEqual(d[0], {
    stop: 'U1040Z1P', platform: 'A', line: '9', type: 'tram', trip: '9_1234_261128', headsign: 'Nákladové nádraží Žižkov',
    scheduled: '2026-11-28T12:02:00+01:00', predicted: '2026-11-28T12:03:30+01:00',
    delay: 90, realtime: true, canceled: false, night: false,
  });
  assert.equal(d[1].trip, 'B_77');
  assert.equal(d[2].trip, null, 'bez ID spoje');
  assert.equal(d[1].type, 'metro');
  assert.equal(d[1].realtime, false);
  assert.equal(d[1].predicted, null);
  assert.equal(d[1].delay, null);
  assert.equal(d[2].canceled, true);
  assert.equal(d[2].night, true);
});

test('pidAdapter: URL a hlavička s klíčem', async () => {
  let seen;
  const a = pidAdapter({
    apiKey: 'K', base: 'https://example.test',
    fetch: async (url, init) => { seen = { url: new URL(url), init }; return new Response(JSON.stringify(golemio)); },
  });
  const d = await a.departures(['U1040Z1P', 'U1040Z102P']);
  assert.equal(d.length, 3);
  assert.equal(seen.url.pathname, '/v2/pid/departureboards');
  assert.deepEqual(seen.url.searchParams.getAll('ids[]'), ['U1040Z1P', 'U1040Z102P']);
  assert.equal(seen.url.searchParams.get('mode'), 'departures');
  assert.equal(seen.url.searchParams.get('limit'), '100', 'API stejně dá nejvýš 100');
  assert.equal(seen.init.headers['X-Access-Token'], 'K');
});

test('pidAdapter: chyba dopravce -> UpstreamError se stavem', async () => {
  const a = pidAdapter({ apiKey: 'K', fetch: async () => new Response('', { status: 429 }) });
  await assert.rejects(a.departures(['U1']), (e) => e instanceof UpstreamError && e.status === 429);
});

function fakeAdapter() {
  const calls = [];
  let fail = null;
  return {
    calls,
    failWith(status) { fail = status; },
    maxStops: 3,
    async departures(stops) {
      calls.push(stops);
      if (fail) throw new UpstreamError(fail);
      return [{ stop: stops[0], line: '1' }];
    },
  };
}

const get = (h, path, headers = {}) => h(new Request(`https://proxy.test${path}`, { headers }));

test('handler: validace, neznámá oblast, health', async () => {
  const h = createHandler({ adapters: { pid: fakeAdapter(), be: null } });
  assert.equal((await get(h, '/v1/departures?region=pid')).status, 400);
  assert.equal((await get(h, '/v1/departures?stops=a,b,c,d')).status, 400, 'nad maxStops');
  assert.equal((await get(h, '/v1/departures?stops=a%20b')).status, 400);
  assert.equal((await get(h, '/v1/departures?region=xx&stops=a')).status, 404);
  assert.equal((await get(h, '/nic')).status, 404);
  assert.deepEqual(await (await get(h, '/v1/health')).json(), { ok: true, regions: ['pid'] });
});

test('handler: cache sdílená mezi pořadím zastávek, stará data při chybě', async () => {
  let t = 0;
  const adapter = fakeAdapter();
  const h = createHandler({ adapters: { pid: adapter }, cache: createCache({ ttl: 30_000, staleTtl: 300_000, now: () => t }) });

  const r1 = await get(h, '/v1/departures?stops=B,A');
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('X-Cache'), 'MISS');
  const body = await r1.json();
  assert.deepEqual(body.stops, ['A', 'B']);
  assert.equal(body.region, 'pid');

  const r2 = await get(h, '/v1/departures?stops=A,B,A');
  assert.equal(r2.headers.get('X-Cache'), 'HIT');
  assert.equal(adapter.calls.length, 1);

  t = 60_000;
  adapter.failWith(500);
  const r3 = await get(h, '/v1/departures?stops=A,B');
  assert.equal(r3.status, 200);
  assert.equal(r3.headers.get('X-Cache'), 'STALE');
  assert.equal((await r3.json()).stale, true);

  t = 10 * 60_000;
  assert.equal((await get(h, '/v1/departures?stops=A,B')).status, 502);
  adapter.failWith(429);
  const r5 = await get(h, '/v1/departures?stops=C');
  assert.equal(r5.status, 503);
  assert.equal(r5.headers.get('Retry-After'), '30');
});

test('handler: souběžné dotazy = jedno volání dopravce', async () => {
  const adapter = fakeAdapter();
  const h = createHandler({ adapters: { pid: adapter } });
  await Promise.all([1, 2, 3].map(() => get(h, '/v1/departures?stops=A')));
  assert.equal(adapter.calls.length, 1);
});

test('handler: CORS jen pro povolený origin', async () => {
  const h = createHandler({ adapters: { pid: fakeAdapter() }, allowedOrigin: 'https://ladant.github.io' });
  const ok = await get(h, '/v1/health', { Origin: 'https://ladant.github.io' });
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), 'https://ladant.github.io');
  const bad = await get(h, '/v1/health', { Origin: 'https://evil.test' });
  assert.equal(bad.headers.get('Access-Control-Allow-Origin'), null);
});

test('mockAdapter: odjezdy v budoucnosti, seřazené, stabilní linky', async () => {
  const now = Date.parse('2026-11-28T12:00:00Z');
  const a = mockAdapter({ now: () => now });
  const d = await a.departures(['U1040Z1P']);
  assert.equal(d.length, 12);
  assert.ok(d.every((x) => Date.parse(x.scheduled) >= now - 60_000));
  const times = d.map((x) => x.predicted ?? x.scheduled);
  assert.deepEqual(times, [...times].sort());
  assert.deepEqual((await a.departures(['U1040Z1P'])).map((x) => x.line), d.map((x) => x.line));
});

test('mockAdapter: platné časy pro libovolná ID', async () => {
  const a = mockAdapter();
  const ids = Array.from({ length: 300 }, (_, i) => `U${i}Z${i % 7}P`);
  for (let i = 0; i < ids.length; i += 30) {
    const d = await a.departures(ids.slice(i, i + 30));
    assert.ok(d.every((x) => x.headsign && Number(x.line) > 0 && !Number.isNaN(Date.parse(x.scheduled))));
  }
});

// Falešné Golemio: stejně jako skutečné vrací nejvýš 100 odjezdů za dotaz, podle času přes všechny sloupky.
function fakeGolemio(perStop) {
  const calls = [];
  const fetch = async (url) => {
    const ids = new URL(url).searchParams.getAll('ids[]');
    calls.push(ids);
    const deps = ids.flatMap((id) => perStop(id).map((min) => ({
      departure_timestamp: { scheduled: new Date(Date.UTC(2026, 10, 28, 12, min)).toISOString() },
      delay: { is_available: false },
      route: { short_name: '1', type: 0 }, stop: { id }, trip: { headsign: 'X' },
    }))).sort((a, b) => a.departure_timestamp.scheduled.localeCompare(b.departure_timestamp.scheduled)).slice(0, 100);
    return new Response(JSON.stringify({ departures: deps }));
  };
  return { fetch, calls };
}

test('pidAdapter: velký uzel se rozdělí do dotazů, aby strop 100 neuseknul pozdější odjezdy', async () => {
  const ids = Array.from({ length: 14 }, (_, i) => `S${i}`);
  const busy = new Set(['S0', 'S1', 'S2', 'S3', 'S4', 'S5']); // 55 odjezdů za 90 minut
  const perStop = (id) => Array.from({ length: busy.has(id) ? 55 : 6 }, (_, i) => Math.floor((i * 90) / (busy.has(id) ? 55 : 6)));
  const g = fakeGolemio(perStop);
  let clock = 1_000_000;
  const a = pidAdapter({ apiKey: 'K', fetch: g.fetch, now: () => clock });

  const first = await a.departures(ids);
  assert.equal(first.length, 6 * 55 + 8 * 6, 'nic se neuseklo');
  assert.ok(g.calls.every((c) => c.length >= 1));
  const firstCalls = g.calls.length;
  assert.ok(firstCalls > 3, 'poprvé se sloupky objevují dělením');

  console.log(`# velký uzel (14 sloupků, 6 vytížených): poprvé ${firstCalls} dotazů`);
  g.calls.length = 0;
  clock += 13_000; // další okno rozpočtu
  const second = await a.departures(ids);
  console.log(`# podruhé ${g.calls.length} dotazů`);
  assert.equal(second.length, first.length);
  assert.ok(g.calls.length < firstCalls, `podruhé podle zapamatovaných velikostí míň dotazů (${g.calls.length} < ${firstCalls})`);
  assert.ok(g.calls.every((c) => c.length < ids.length), 'a už žádný dotaz na všechno najednou');
  const counts = new Map();
  for (const d of second) counts.set(d.stop, (counts.get(d.stop) ?? 0) + 1);
  assert.equal(counts.get('S0'), 55);
  assert.equal(counts.get('S13'), 6);
});

test('pidAdapter: klidný uzel = jeden dotaz', async () => {
  const g = fakeGolemio(() => [1, 20, 40]);
  const a = pidAdapter({ apiKey: 'K', fetch: g.fetch });
  const d = await a.departures(['A', 'B', 'C']);
  assert.equal(d.length, 9);
  assert.equal(g.calls.length, 1);
});

test('pidAdapter: jeden sloupek na stropu se nedělí donekonečna', async () => {
  const g = fakeGolemio(() => Array.from({ length: 150 }, (_, i) => i % 90));
  const a = pidAdapter({ apiKey: 'K', fetch: g.fetch });
  const d = await a.departures(['X']);
  assert.equal(d.length, 100);
  assert.equal(g.calls.length, 1);
});

test('pidAdapter: po 429 nevolá Golemio, dokud neuplyne Retry-After', async () => {
  let t = 1_000_000;
  let calls = 0;
  const a = pidAdapter({
    apiKey: 'K', now: () => t,
    fetch: async () => { calls++; return calls === 1 ? new Response('', { status: 429, headers: { 'Retry-After': '8' } }) : new Response(JSON.stringify({ departures: [] })); },
  });
  await assert.rejects(a.departures(['A']), (e) => e.status === 429 && e.retryAfter === 8);
  t += 3_000;
  await assert.rejects(a.departures(['A']), (e) => e.status === 429 && e.retryAfter === 5);
  assert.equal(calls, 1, 'během pauzy se nevolá');
  t += 6_000;
  assert.deepEqual(await a.departures(['A']), []);
  assert.equal(calls, 2);
});

test('pidAdapter: vlastní rozpočet dotazů hlídá limit klíče dřív, než přijde 429', async () => {
  let t = 5_000_000;
  let calls = 0;
  const a = pidAdapter({ apiKey: 'K', now: () => t, fetch: async () => { calls++; return new Response(JSON.stringify({ departures: [] })); } });
  for (let i = 0; i < 18; i++) await a.departures([`S${i}`]);
  assert.equal(calls, 18);
  await assert.rejects(a.departures(['X']), (e) => e.status === 429 && e.retryAfter >= 1 && e.retryAfter <= 12);
  assert.equal(calls, 18, '19. dotaz v okně se neodešle');
  t += 12_500;
  await a.departures(['X']);
  assert.equal(calls, 19, 'po uplynutí okna zase jde');
});

test('handler: 429 od dopravce = 503 s Retry-After podle dopravce', async () => {
  const adapter = { maxStops: 3, async departures() { throw new UpstreamError(429, 'budget', 7); } };
  const h = createHandler({ adapters: { pid: adapter } });
  const r = await get(h, '/v1/departures?stops=A');
  assert.equal(r.status, 503);
  assert.equal(r.headers.get('Retry-After'), '7');
});
