# Pakke 3 – Strekkoder, tagger og produktetiketter

[Avsluttende kontroll og produksjonsplan](product-barcodes-release-readiness.md)

## 3A – Katalog og produktoppslag

- Katalogsynken leser Shopify-tagger i begge støttede versjoner. Versjon 2026-04 leser `barcode`. Kataloginnstillingen `SHOPIFY_CATALOG_API_VERSION=2026-10` leser `barcodes`, og en ufullstendig forbindelse stopper siden ved eksisterende sjekkpunkt. [Shopifys versjonsnotater](https://shopify.dev/changelog/release-notes/2026-10)
- Migrasjonen lagrer koder ved siden av variantens UUID og Shopify Variant-ID. Råverdier, ledende nuller og koder delt av flere varianter beholdes. Nye observasjoner legges til eksisterende koder. Samme kode på samme variant lagres én gang. En tidligere observert kode blir derfor fortsatt søkbar selv om Shopify senere slutter å returnere den.
- Skann i strekkodefeltet med håndskanner i tastaturmodus med Enter-suffiks. Oppslaget er eksakt og omfatter hele Snake-registeret, inkludert inaktive varianter. Ved flere treff vises antall varianter, og operatøren velger selv. Status og tagger filtreres før paginering.
- Foretrukket etikettkode lagres i Snake. Katalogen importerer metadata for aktive Shopify-varianter gjennom den ordinære Pakke 2-synken. Inaktive varianter som allerede ligger i Snake deltar i konfliktkontrollen. Inaktive Shopify-varianter som aldri er importert krever egen katalogavklaring før eventuell tildeling.

## 3B – Utskrift

- Fra produktlisten kan operatøren velge varianter på flere sider og angi kopiantall per variant. Produktdetaljen har samme utskriftsvalg for enkeltvarianten.
- A4 bruker de eksisterende beregningene for retning, marger, mellomrom og kapasitet. A4 og rull bruker etikettdimensjoner i millimeter og nettleserens utskriftsdialog. Rullformatet krever samsvarende innstilling for mediet i skriverdriveren.
- Etiketter bruker Code 128, ti moduler frisone på hver side, modulbredde 4 × 25,4 / 300 mm og 11 mm stolpehøyde. Forhåndsvisningen sperrer utskrift ved utilstrekkelig bredde. Koder med kontrolltegn eller tegn utenfor utskrivbar ASCII beholdes som rådata og merkes som problematiske for formatet.
- Valgfri pris er sist synkroniserte Shopify-salgspris i NOK. Rullutskrift går via skriverdriveren, med Brother QL-1100 som første fysiske akseptansemål.

## 3C – Fundament

- En ren forhåndsvisningsfunksjon vurderer kandidater mot en katalog- og reservasjonsoversikt. Formatvalg kan byttes uavhengig av denne funksjonen. En privat SQL-funksjon reserverer én kandidat eller en hel batch atomisk. Bruk samme operasjons-ID, variant, kandidat og aktør ved gjentakelse etter usikkert utfall. Databasen beholder aktør, tidspunkt og kobling til variant.
- Katalogimport og reservasjon deler transaksjonslås. Reservasjon kontrollerer alle lagrede koder, også på inaktive varianter. Unikhetskrav gjelder reservasjonsloggen, slik at eksisterende produsentduplikater fortsatt kan importeres.
- Fundamentet har ingen produksjonsinngang. Før aktivering kreves godkjent kodeformat, bekreftet dekning av inaktive Shopify-varianter, en beskyttet bekreftelsesflyt og en Shopify-skriveflyt som leser og kontrollerer siste komplette strekkodeliste før skriving og avstemmer usikre svar. Eventuelle interne koder merkes som interne.

## Endrede filer

| Område | Filer |
| --- | --- |
| Shopify-katalog | `lib/shopify/catalog-sync.ts`, `lib/shopify/catalog-source.ts`, `lib/shopify/sync-products.ts` |
| Produkt-API og visninger | `app/api/products/route.ts`, `lib/inventory/product-query.ts`, `app/products/page.tsx`, `app/products/[id]/page.tsx`, `app/components/products/types.ts` |
| Utskrift og forhåndsvisning | `app/components/products/ProductLabels.tsx`, `app/components/labels/LabelPreviewNavigation.tsx`, `app/locations/labels/A4Preview.tsx`, `lib/labels/code128.ts`, `lib/labels/product-labels.ts` |
| Database og reservasjon | `supabase/migrations/20261201120000_product_barcodes_and_tags.sql`, `lib/inventory/barcode-reservation-preview.ts` |
| Tester | `tests/product-barcodes.test.ts`, `tests/database/product-barcodes.sql`, `tests/operational-quality.test.mjs`, `tests/roy-phase-2a-sync-persistence.integration.test.ts`, `scripts/product-barcode-reservation-acceptance.mjs` |
| Dokumentasjon | `docs/product-barcodes-and-labels.md` |

## Lokal verifikasjon

Kjør `npm test`, `npm run lint`, `node_modules/.bin/tsc.cmd --noEmit --incremental false` og `npm run build`. SQL-fixturen er `tests/database/product-barcodes.sql`. Konkurransetesten `scripts/product-barcode-reservation-acceptance.mjs` krever `psql` og den dedikerte PostgreSQL-fixturen under `coverage/package3-pg`, på port 55439, med databasen `snake_phase2a_test_barcode`. Bruk utelukkende syntetiske produkter i denne instansen.

## Fysisk akseptanse

1. Skriv ut A4 og rull i 100 % skala med topp- og bunntekst slått av. Mål etiketten, strekkodens modulbredde og begge frisonene.
2. Skriv ut på Brother QL-1100 med faktisk rullbredde og driverformat. Verifiser sidebytte, kutt, avstand og kopiantall med minst to varianter i samme jobb.
3. Skann gruppevis med håndskanneren som skal brukes på lageret. Verifiser ledende nuller, skilletegn, kort og lang kode, ukjent kode og duplikat som også finnes på inaktiv variant.
4. Kontroller produktnavn, variant, valgfri pris og at eksisterende lokasjonsetiketter fortsatt kan skrives ut og skannes på A4.

## Anbefalt utrullingsrekkefølge

1. Etter godkjenning, bruk migrasjonen før applikasjonsversjonen. Verifiser tilgang og filtrering i testmiljø med syntetiske data.
2. Verifiser en leseside fra Shopify 2026-10 i testmiljø, inkludert en variant med flere koder. Kontroller responsversjon, komplett strekkodeliste og råverdier før kataloginnstillingen endres i produksjon.
3. Godkjenn de fysiske utskrifts- og skannertestene før ordinær bruk av produktetiketter.
4. Hold 3C utilgjengelig frem til egen godkjenning av format, kompatibilitet og Shopify-skriveflyt.
