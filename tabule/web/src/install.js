// Pomoc s instalací na plochu. Vynutit ji nejde (prohlížeč ji nechá vždy na uživateli), jen nabídnout:
//   Android / Chromium: událost beforeinstallprompt -> vlastní tlačítko, které otevře systémový dialog
//   iPhone / iPad (Safari): žádný dialog neexistuje, jen návod "Sdílet -> Přidat na plochu"
//   ostatní: odkaz v patičce s obecným návodem
// Rozhodování je tady bez DOM, aby šlo testovat.

export const DISMISS_DAYS = 30;

export function isIos(ua = '', platform = '', maxTouchPoints = 0) {
  // iPadOS 13+ se hlásí jako Mac, pozná se podle dotykové obrazovky
  return /iPad|iPhone|iPod/.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1);
}

// Co ukázat: 'prompt' (tlačítko Nainstalovat), 'ios' (návod), 'manual' (obecný návod) nebo null.
//   forced = uživatel sám klepl na odkaz v patičce, ignoruje se dřívější zavření.
export function installHint({ standalone = false, ios = false, canPrompt = false, dismissedAt = 0, now = Date.now(), forced = false } = {}) {
  if (standalone) return null; // už běží z plochy
  const dismissed = dismissedAt && now - dismissedAt < DISMISS_DAYS * 86_400_000;
  if (dismissed && !forced) return null;
  if (canPrompt) return 'prompt';
  if (ios) return 'ios';
  return forced ? 'manual' : null;
}
