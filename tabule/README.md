# Odjezdy MHD (tabule)

PWA, která po otevření ukáže odjezdy z nejbližšího zastávkového uzlu a odpočet do odjezdu.
Návrh a rozsah: dokument „MHD tabule odjezdů – návrh v1“. Pilot je Praha (PID), Belgie přijde později.
Se zbytkem repozitáře („Co pojede?“) nesdílí kód ani nasazení.

```
telefon (PWA)  ──/v1/departures──►  proxy (serverless, cache 45 s)  ──►  Golemio API (PID)
     │                                 jediné místo s API klíči           později STIB, De Lijn, TEC…
     └── data/stops-pid.json (uzly a sloupky, 0,3 MB gzip, z data.pid.cz)
```

| Cesta | Obsah |
| --- | --- |
| `proxy/handler.js` | obecný fetch handler: `/v1/departures`, `/v1/health`, validace, CORS |
| `proxy/cache.js` | sdílená cache (TTL 45 s), jedno volání dopravce pro souběžné dotazy, při chybě starší data do 5 min |
| `proxy/format.js` | sjednocený formát odjezdů pro všechny dopravce |
| `proxy/adapters/pid.js` | Praha přes Golemio `/v2/pid/departureboards` |
| `proxy/adapters/mock.js` | vymyšlené odjezdy pro vývoj bez klíče |
| `proxy/worker.js`, `wrangler.toml` | nasazení na Cloudflare Workers: všechny dotazy jdou do jedné instance (Durable Object), takže cache sdílí všechny telefony |
| `proxy/dev-server.js` | lokální proxy na Node |
| `scripts/build-stops.mjs` | seznam zastávek PID → `web/public/data/stops-pid.json` |
| `web/src/core.js` | výpočty bez DOM: nejbližší uzly, hledání, seskupení po směrech, oblíbené, odpočet |
| `web/src/store.js` | co se ukládá v telefonu (oblíbené, poloha, poslední odjezdy) |
| `web/src/main.js` | obrazovka, přepínání swipem/šipkami, obnovení 25 s při otevřené aplikaci |
| `web/public/sw.js` | offline: aplikace a zastávky z cache, odjezdy vždy ze sítě |

## Golemio: co je ověřeno naživo (28. 11. 2026)

- Tvar odpovědi `/v2/pid/departureboards` sedí s dokumentací; hlavička `X-Access-Token`, parametr `ids[]`.
  Golemio samo cachuje 5 s (`s-maxage=5`).
- **Strop 100 odjezdů na dotaz**, ať je `limit` jakýkoli, řazených podle času přes všechny sloupky dohromady;
  stránkovat nejde. U velkého uzlu (Karlovo náměstí) by 100 odjezdů pokrylo jen ~18 minut, proto adaptér
  dělí sloupky do dotazů podle zapamatovaných velikostí a dotaz na stropu rozpůlí.
- **Limit klíče: 20 dotazů za ~10–12 s**, pak `429` s `Retry-After` (~8 s). Adaptér hlídá vlastní rozpočet
  (18 dotazů za 12 s) a po 429 nevolá nic, dokud neuplyne pauza; proxy pak odpoví starší cache nebo 503.
- Cena jednoho uzlu v dotazech na Golemio při horizontu 60 minut: klidný uzel (Bulovka, 5 sloupků) 1,
  Václavské náměstí a Anděl 3–4, Karlovo náměstí poprvé 12 a pak ~7. Cache drží odjezdy 45 s a souběžné
  dotazy spojí, takže se to platí jednou za 45 s na uzel, ať ho sleduje kolik lidí chce.

Z toho plyne **strop pro jeden klíč: zhruba 10–20 různých uzlů sledovaných zároveň** (podle jejich velikosti).
Na provoz pro veřejnost to nestačí: buď vyšší limit od Golemia, nebo celosíťový feed (GTFS Realtime celé PID
jednou za 20–30 s, odjezdy se počítají v proxy z jízdního řádu, ~3 dotazy za minutu bez ohledu na počet uživatelů;
formát pro telefon se nemění). Na Cloudflare zajišťuje sdílení cache jedna globální instance proxy
(Durable Object); Cache API by sdílelo jen v rámci datacentra a na `*.workers.dev` nefunguje.

## Vývoj

```bash
cd tabule
npm install
npm run stops        # stáhne zastávky PID (data.pid.cz)
npm run dev:proxy    # proxy na :8787; bez GOLEMIO_API_KEY s vymyšlenými daty
npm run dev          # aplikace na :5173, /v1 jde na proxy
npm test
```

Se skutečnými daty: `GOLEMIO_API_KEY=… npm run dev:proxy` (klíč zdarma po registraci na api.golemio.cz).

## Nasazení (zatím neproběhlo)

1. Proxy: `cd tabule/proxy && npx wrangler deploy` (lokálně `npx wrangler dev --var MOCK:1`), klíč `npx wrangler secret put GOLEMIO_API_KEY`,
   v `wrangler.toml` zúžit `ALLOWED_ORIGIN` na origin aplikace.
2. Aplikace: `VITE_API_BASE=https://<proxy>.workers.dev npm run stops && npm run build` → statický `dist/`
   (relativní cesty, funguje i v podsložce GitHub Pages).

## Hotovo v základu

- nejbližší uzel podle GPS, 2.–4. nejbližší šipkami / swipem / tečkami
- hlavička: název uzlu, vzdálenost, čas aktualizace, ruční obnovení
- místo = přestupní uzel PID se všemi sloupky (nástupišti); uzel s víc názvy (Pražské Jezulátko / Tyršův dům,
  Václavské náměstí / Můstek) je jedno místo, v záhlaví je název části, ke které jsi nejblíž
- odjezdy po sloupcích (směrech); jeden řádek na linku a cíl s třemi nejbližšími časy
  (`3 min · 11 · 19`), živě (●) vs. podle řádu (kurzíva), zpoždění
- oblíbené platí jen pro konkrétní sloupek: hvězdička u linky = „tahle linka z tohoto nástupiště“
  (nepřenáší se na jiný sloupek ani jinou zastávku, výluková varianta se stejným číslem se chytí);
  hvězdička v záhlaví sloupku = všechny linky z něj
- sloupky s oblíbenými jsou nahoře, ostatní sbalené do jednoho řádku s nejbližšími odjezdy (klepnutím
  se rozbalí); uzel bez oblíbených je rozbalený; „Jen oblíbené“ skryje zbytek
- přepínač „Seznam“: prostý seznam všech odjezdů za sebou podle času (nástupiště jako malý štítek),
  oblíbené jen zvýrazněné; „Jen oblíbené“ funguje v obou zobrazeních
- „Uložit místo“: celá zastávka jako oblíbená; uložená místa jsou tlačítka pod lištou a jedním klepnutím
  se přepne na ně, i když u nich ještě nejsi. Ručně vybrané místo se nepamatuje: po novém otevření nebo
  po 10 minutách mimo aplikaci se zase začne u GPS
- záloha: v patičce „Zálohovat“ uloží oblíbené, uložená místa a zobrazení do souboru `odjezdy-zaloha-RRRR-MM-DD.json`
  (na telefonu přes „Sdílet“ → Soubory), „Obnovit ze zálohy“ je načte zpět a přidá k těm, které v aplikaci už jsou.
  Záloha se hodí při změně adresy aplikace, při přechodu ze Safari na aplikaci na ploše a kdyby prohlížeč smazal data
- detail odjezdu: klepnutí na čas nebo řádek ukáže jízdní řád, skutečný odjezd, zpoždění a „Připnout“
- připnutý spoj: podržení času ho připne do pruhu nahoře (nejvýš 6). Pruh ukazuje odpočet do skutečného odjezdu
  (pod dvě minuty `m:ss`), zpoždění, „zrušeno“ (Golemio označí spoj), „zmizel z tabule“ (zmizel dřív, než měl odjet)
  a po odjezdu se sám zahodí. Odjezdy z připnuté zastávky se stahují zvlášť, i když jsi jinde. Funguje jen při
  otevřené aplikaci; notifikace by potřebovaly server (viz plán v dokumentu)
- legenda dole: ● živě, kurzíva = podle řádu, horní index `+2` = zpoždění v minutách (v čase už započítané)
- instalace na plochu: vynutit ji nejde, aplikace pomáhá. Android / Chromium: tlačítko „Nainstalovat“ (systémový dialog,
  po události `beforeinstallprompt`). iPhone: návod „Sdílet → Přidat na plochu“ s upozorněním na zálohu oblíbených.
  Banner se dá zavřít a vrací se po 30 dnech, odkaz „Přidat na plochu“ v patičce funguje vždy; z plochy se nic nenabízí.
  PNG ikony (180, 192, 512, maskable) jsou v `web/public/icons`, vyrenderované `node scripts/build-icons.mjs`
- bez sítě poslední data s časem; zakázaná poloha → hledání zastávky; prázdný stav „nic neodjíždí“
- poslední poloha a zastávka se ukáže hned při otevření, GPS ji pak upřesní

## Další kroky

- klíč Golemio, ověřit skutečný tvar odpovědi a limity (adaptér je napsaný podle dokumentace, netestovaný naživo)
- nasadit proxy a aplikaci, test na iPhonu a Androidu (poloha, ukládání, návrat do aplikace)
- denní obnova `stops-pid.json` v CI
- před veřejným provozem: zeptat se Golemia na vyšší limit klíče, nebo přejít na celosíťový GTFS Realtime feed (viz Golemio výše)
- Belgie: adaptéry za stejným formátem (`region=be`), seznam zastávek z GTFS
