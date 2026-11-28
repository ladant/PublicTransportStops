import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBackup, parseBackup, mergeBackup, backupFileName } from '../web/src/backup.js';

const state = {
  favStops: ['U54Z2P'], favLines: ['U54Z1P|3', 'U54Z1P|24'],
  places: [{ id: 1072, name: 'Václavské náměstí', lat: 50.08182, lon: 14.42551 }],
  view: 'list', onlyFavs: true,
  position: { lat: 1, lon: 2 }, deps: { n54: { departures: [] } },
};

test('záloha obsahuje oblíbené a nastavení, ne polohu a odjezdy', () => {
  const b = createBackup(state, new Date('2026-11-28T12:00:00Z'));
  assert.deepEqual(Object.keys(b).sort(), ['app', 'favLines', 'favStops', 'onlyFavs', 'places', 'savedAt', 'version', 'view']);
  assert.equal(b.savedAt, '2026-11-28T12:00:00.000Z');
  assert.equal(backupFileName(new Date('2026-11-28T12:00:00Z')), 'odjezdy-zaloha-2026-11-28.json');
  assert.equal(createBackup({}).view, 'groups');
});

test('záloha -> text -> obnovení do prázdné aplikace dá totéž', () => {
  const parsed = parseBackup(JSON.stringify(createBackup(state)));
  assert.equal(parsed.ok, true);
  const { state: out, added } = mergeBackup({}, parsed.backup);
  assert.deepEqual(out.favLines, state.favLines);
  assert.deepEqual(out.favStops, state.favStops);
  assert.deepEqual(out.places, state.places);
  assert.equal(out.view, 'list');
  assert.equal(out.onlyFavs, true);
  assert.deepEqual(added, { stops: 1, lines: 2, places: 1 });
});

test('obnovení slučuje, nic nemaže ani neduplikuje', () => {
  const existing = { favStops: [], favLines: ['U54Z1P|3', 'U54Z2P|24'], places: [{ id: 1072, name: 'jiný název', lat: 1, lon: 1 }, { id: 5, name: 'Pětka', lat: 50, lon: 14 }], deps: { x: 1 } };
  const { state: out, added } = mergeBackup(existing, parseBackup(JSON.stringify(createBackup(state))).backup);
  assert.deepEqual(out.favLines.sort(), ['U54Z1P|24', 'U54Z1P|3', 'U54Z2P|24']);
  assert.deepEqual(out.places.map((p) => p.id), [1072, 5], 'stejné ID místa se nepřidá podruhé, původní zůstane');
  assert.equal(out.places[0].name, 'jiný název');
  assert.deepEqual(added, { stops: 1, lines: 1, places: 0 });
  assert.deepEqual(out.deps, { x: 1 }, 'ostatní stav se nemění');
});

test('neplatné soubory se odmítnou, nic se nezapíše', () => {
  const bad = (x) => parseBackup(typeof x === 'string' ? x : JSON.stringify(x));
  assert.equal(bad('nejsou data').ok, false);
  assert.equal(bad({ app: 'jina-appka', version: 1 }).ok, false);
  assert.equal(bad({ app: 'mhd-tabule', version: 2 }).ok, false);
  assert.equal(bad({ app: 'mhd-tabule', version: 1, favLines: ['<script>alert(1)</script>'] }).ok, false, 'klíče jen z povolených znaků');
  assert.equal(bad({ app: 'mhd-tabule', version: 1, favLines: 'x' }).ok, false);
  assert.equal(bad({ app: 'mhd-tabule', version: 1, places: [{ id: 1, name: 'x', lat: 999, lon: 0 }] }).ok, false);
  assert.equal(bad({ app: 'mhd-tabule', version: 1, favStops: Array.from({ length: 2001 }, (_, i) => `S${i}`) }).ok, false, 'rozumný strop');
  assert.equal(bad({ app: 'mhd-tabule', version: 1 }).ok, true, 'prázdná záloha je v pořádku');
});
