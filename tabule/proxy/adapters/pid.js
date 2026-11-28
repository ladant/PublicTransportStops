import { routeType, UpstreamError } from '../format.js';

// Praha (PID) přes Golemio API: GET /v2/pid/departureboards, hlavička X-Access-Token.
//
// Ověřeno naživo (28. 11. 2026): API vrátí nejvýš 100 odjezdů za dotaz, ať je `limit` jakýkoli,
// seřazených podle času přes všechny dotazované sloupky dohromady, a stránkovat nejde (`offset`
// nic nevrací, `skip` je neplatný). U velkého uzlu by 100 odjezdů pokrylo jen ~20 minut a řidší
// linky by se vůbec neukázaly. Proto se sloupky dělí do dotazů tak, aby se každý vešel pod strop:
// podle velikostí z minula, a dotaz, který přesto narazí na strop, se rozpůlí.
//
// Ověřeno naživo i limit klíče: 20 dotazů za ~10–12 s, pak 429 s Retry-After (~8 s). Proto adaptér
// sám hlídá rozpočet dotazů (BUDGET za WINDOW) a po 429 nevolá nic, dokud neuplyne Retry-After;
// volající dostane UpstreamError(429) a proxy odpoví starší cache. Počet dotazů na uzel je tak
// důvod držet horizont kratší (60 min) a cache delší (viz cache.js).
const CAP = 100;
const TARGET = 85; // plánovaný součet odjezdů na dotaz, rezerva pod stropem
const GUESS = 10; // odhad pro sloupek, který ještě neznáme
const MINUTES_AFTER = 60;
const BUDGET = 18; // z naměřených 20
const WINDOW_MS = 12_000;

export function pidAdapter({ apiKey, base = 'https://api.golemio.cz', fetch: doFetch = globalThis.fetch, now = Date.now }) {
  const sizes = new Map(); // gtfsId -> kolik odjezdů za MINUTES_AFTER vrátil naposledy
  let recent = []; // časy posledních dotazů
  let pausedUntil = 0;

  async function call(ids) {
    const t = now();
    if (t < pausedUntil) throw new UpstreamError(429, 'paused', Math.ceil((pausedUntil - t) / 1000));
    recent = recent.filter((x) => x > t - WINDOW_MS);
    if (recent.length >= BUDGET) throw new UpstreamError(429, 'budget', Math.ceil((recent[0] + WINDOW_MS - t) / 1000));
    recent.push(t);
    const u = new URL('/v2/pid/departureboards', base);
    for (const id of ids) u.searchParams.append('ids[]', id);
    u.searchParams.set('mode', 'departures'); // bez spojů, které tu končí
    u.searchParams.set('order', 'real');
    u.searchParams.set('minutesAfter', String(MINUTES_AFTER));
    u.searchParams.set('limit', String(CAP));
    u.searchParams.set('preferredTimezone', 'Europe/Prague');
    const res = await doFetch(u, { headers: { 'X-Access-Token': apiKey, Accept: 'application/json' } });
    if (res.status === 429) {
      const wait = Number(res.headers.get('Retry-After')) || 10;
      pausedUntil = now() + wait * 1000;
      throw new UpstreamError(429, undefined, wait);
    }
    if (!res.ok) throw new UpstreamError(res.status);
    const body = await res.json();
    return { rawCount: body?.departures?.length ?? 0, departures: normalizePid(body) };
  }

  const size = (id) => sizes.get(id) ?? GUESS;

  async function cover(ids) {
    const { rawCount, departures } = await call(ids);
    const counts = new Map(ids.map((id) => [id, 0]));
    for (const d of departures) counts.has(d.stop) && counts.set(d.stop, counts.get(d.stop) + 1);
    for (const [id, n] of counts) sizes.set(id, n);
    if (rawCount < CAP || ids.length === 1) return departures; // jeden sloupek na stropu = nejvýš to, co API dá
    const [a, b] = halve(ids, size);
    return (await Promise.all([cover(a), cover(b)])).flat();
  }

  return {
    maxStops: 30, // největší uzel PID má 31 sloupků, klient posílá po 30
    async departures(stops) {
      return (await Promise.all(pack(stops, size).map(cover))).flat();
    },
  };
}

// Sloupky po řadě do dotazů, každý s odhadem nejvýš TARGET odjezdů.
export function pack(ids, size) {
  const chunks = [];
  let cur = [];
  let sum = 0;
  for (const id of ids) {
    if (cur.length && sum + size(id) > TARGET) { chunks.push(cur); cur = []; sum = 0; }
    cur.push(id);
    sum += size(id);
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

// Rozdělí sloupky na dvě neprázdné skupiny s podobným součtem velikostí.
export function halve(ids, size) {
  const a = [];
  const b = [];
  let sa = 0;
  let sb = 0;
  for (const id of [...ids].sort((x, y) => size(y) - size(x))) {
    if (sa <= sb) { a.push(id); sa += size(id); } else { b.push(id); sb += size(id); }
  }
  return [a, b];
}

export function normalizePid(body) {
  return (body?.departures ?? []).map((d) => {
    const realtime = Boolean(d.delay?.is_available);
    return {
      stop: d.stop?.id ?? null,
      platform: d.stop?.platform_code ?? null,
      line: String(d.route?.short_name ?? '?'),
      type: routeType(d.route?.type),
      trip: d.trip?.id ?? null,
      headsign: d.trip?.headsign ?? '',
      scheduled: d.departure_timestamp?.scheduled ?? null,
      predicted: realtime ? d.departure_timestamp?.predicted ?? null : null,
      delay: realtime ? d.delay.seconds ?? (d.delay.minutes ?? 0) * 60 : null,
      realtime,
      canceled: Boolean(d.trip?.is_canceled),
      night: Boolean(d.route?.is_night),
    };
  }).filter((d) => d.stop && d.scheduled);
}
