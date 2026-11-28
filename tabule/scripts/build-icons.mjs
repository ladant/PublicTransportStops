// Vyrenderuje PNG ikony ze web/public/icons/icon.svg (iPhone SVG ikonu na ploše nepoužije, Android chce PNG).
// Jednorázově, výsledek je v repozitáři. Potřebuje Playwright (`npm i -D playwright`, nebo globálně):
//   node scripts/build-icons.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const dir = join(dirname(fileURLToPath(import.meta.url)), '../web/public/icons');
const svg = readFileSync(join(dir, 'icon.svg'), 'utf8');
const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

// maskable: obsah musí být uvnitř bezpečné zóny (kruh ~80 %), okolí vyplní pozadí ikony
const jobs = [
  { file: 'icon-180.png', size: 180, scale: 1 }, // apple-touch-icon
  { file: 'icon-192.png', size: 192, scale: 1 },
  { file: 'icon-512.png', size: 512, scale: 1 },
  { file: 'icon-maskable-512.png', size: 512, scale: 0.78 },
];

const browser = await chromium.launch();
for (const { file, size, scale } of jobs) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  const inner = Math.round(size * scale);
  await page.setContent(`<body style="margin:0;background:#14181f;display:grid;place-items:center;width:${size}px;height:${size}px"><img src="${dataUrl}" width="${inner}" height="${inner}"></body>`);
  await page.screenshot({ path: join(dir, file) });
  await page.close();
  console.log(file, size);
}
await browser.close();
