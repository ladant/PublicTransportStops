import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installHint, isIos, DISMISS_DAYS } from '../web/src/install.js';

const DAY = 86_400_000;
const now = Date.parse('2026-11-28T12:00:00Z');

test('rozpoznání iPhonu a iPadu (i iPadOS, který se hlásí jako Mac)', () => {
  assert.equal(isIos('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1'), true);
  assert.equal(isIos('Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X)'), true);
  assert.equal(isIos('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', 'MacIntel', 5), true, 'iPadOS');
  assert.equal(isIos('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', 'MacIntel', 0), false, 'skutečný Mac');
  assert.equal(isIos('Mozilla/5.0 (Linux; Android 14; Pixel 7) Chrome/120', 'Linux armv8l', 5), false);
});

test('už nainstalovaná aplikace nic nenabízí, ani na požádání', () => {
  assert.equal(installHint({ standalone: true, canPrompt: true, forced: true }), null);
  assert.equal(installHint({ standalone: true, ios: true }), null);
});

test('Android / Chromium: tlačítko jen když prohlížeč dal událost', () => {
  assert.equal(installHint({ canPrompt: true }), 'prompt');
  assert.equal(installHint({}), null, 'bez události a bez iOS se nenabízí samo');
});

test('iPhone: návod, i když není žádná událost', () => {
  assert.equal(installHint({ ios: true }), 'ios');
});

test('zavřené upozornění se ukáže znovu až po 30 dnech, odkaz v patičce funguje vždy', () => {
  const recent = now - 10 * DAY;
  assert.equal(installHint({ ios: true, dismissedAt: recent, now }), null);
  assert.equal(installHint({ canPrompt: true, dismissedAt: recent, now }), null);
  assert.equal(installHint({ ios: true, dismissedAt: now - (DISMISS_DAYS + 1) * DAY, now }), 'ios');
  assert.equal(installHint({ ios: true, dismissedAt: recent, now, forced: true }), 'ios');
  assert.equal(installHint({ dismissedAt: recent, now, forced: true }), 'manual', 'ostatní prohlížeče: obecný návod');
  assert.equal(installHint({ canPrompt: true, dismissedAt: recent, now, forced: true }), 'prompt');
});
