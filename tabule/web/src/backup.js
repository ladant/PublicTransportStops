// Záloha a obnovení oblíbených do souboru. Bez DOM, aby šla testovat; store.js a main.js ji jen volají.
//
// Co se zálohuje: oblíbené sloupky a linky, uložená místa, zobrazení a filtr. Poloha a poslední odjezdy ne.
// Obnovení slučuje: oblíbené ze zálohy se přidají k těm, které už v aplikaci jsou.

export const BACKUP_APP = 'mhd-tabule';
const MAX_ITEMS = 2000;
const KEY = /^[A-Za-z0-9_.:|-]{1,60}$/;

export function createBackup(state, now = new Date()) {
  return {
    app: BACKUP_APP,
    version: 1,
    savedAt: now.toISOString(),
    favStops: state.favStops ?? [],
    favLines: state.favLines ?? [],
    places: state.places ?? [],
    view: state.view === 'list' ? 'list' : 'groups',
    onlyFavs: Boolean(state.onlyFavs),
  };
}

export const backupFileName = (now = new Date()) => `odjezdy-zaloha-${now.toISOString().slice(0, 10)}.json`;

const isKeyList = (v) => Array.isArray(v) && v.length <= MAX_ITEMS && v.every((x) => typeof x === 'string' && KEY.test(x));
const isPlace = (p) => p && Number.isInteger(p.id) && typeof p.name === 'string' && p.name.length > 0 && p.name.length <= 120
  && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;

// Text ze souboru -> { ok: true, backup } nebo { ok: false, error }. Nic se nezapisuje.
export function parseBackup(text) {
  let b;
  try { b = JSON.parse(text); } catch { return { ok: false, error: 'Soubor není záloha (neplatný JSON).' }; }
  if (!b || b.app !== BACKUP_APP) return { ok: false, error: 'Soubor není záloha této aplikace.' };
  if (b.version !== 1) return { ok: false, error: 'Záloha je z novější verze aplikace.' };
  if (!isKeyList(b.favStops ?? []) || !isKeyList(b.favLines ?? [])) return { ok: false, error: 'Záloha je poškozená (oblíbené).' };
  if (!Array.isArray(b.places ?? []) || (b.places ?? []).length > MAX_ITEMS || !(b.places ?? []).every(isPlace)) return { ok: false, error: 'Záloha je poškozená (uložená místa).' };
  return { ok: true, backup: b };
}

const union = (a, b) => [...new Set([...(a ?? []), ...(b ?? [])])];

// Sloučí zálohu do stavu a vrátí nový stav plus počty přidaných položek.
export function mergeBackup(state, backup) {
  const places = [...(state.places ?? [])];
  let addedPlaces = 0;
  for (const p of backup.places ?? []) {
    if (places.some((x) => x.id === p.id)) continue;
    places.push({ id: p.id, name: p.name, lat: p.lat, lon: p.lon });
    addedPlaces++;
  }
  const favStops = union(state.favStops, backup.favStops);
  const favLines = union(state.favLines, backup.favLines);
  return {
    state: { ...state, favStops, favLines, places, view: backup.view === 'list' ? 'list' : 'groups', onlyFavs: Boolean(backup.onlyFavs) },
    added: {
      stops: favStops.length - (state.favStops ?? []).length,
      lines: favLines.length - (state.favLines ?? []).length,
      places: addedPlaces,
    },
  };
}
