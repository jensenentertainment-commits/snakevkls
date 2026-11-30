# Snake V1.1 Pakke 2 Shopify Sync

Lokal leveranse 30.11.2026. Ingen produksjonsendring, faktisk Shopify-synk,
Cron-aktivering, WAF-endring, commit eller deploy er utført.

## Implementering

Eksisterende paginerte motor, variantidentitet, transaksjonelle sideinnskrivinger,
leases, beskyttet backfill og atomisk sluttavstemming beholdes.

- Administrativ synkseksjon på Produkter erstatter den gamle enkle synkknappen.
  Viser siste vellykkede kjøring uavhengig av siste forsøk, behandlede varianter,
  sider, checkpoint, aktiv lease, pause, avbrudd, feil og blokkert sluttavstemming.
- Én eksplisitt manuell start fortsetter i bolker på høyst 10 sider / 40 sekunder
  myk tidsgrense. Det er ingen automatisk oppstart ved sideåpning eller omlasting.
  Status hentes hvert 10. sekund. Stoppknappen hindrer neste bolk; den avbryter
  ikke en pågående databasetransaksjon.
- POST krever `action: start|resume` og `expectedRunId`. Databasekontrollen
  bruker eksisterende advisory lock og avviser foreldet status. En gjentatt
  resume etter fullføring returnerer samme fullføring, ikke en ny kjøring.
- Ved nettverksfeil gjentas ikke POST automatisk. Hent lagret status; vent ut
  en aktiv lease før gjenopptakelse. Motorens eksisterende kontroll for uavklart
  databaseutfall beholdes. Allerede lagrede sider blir ikke tilbakestilt.
- Identiske variant-ID-er på samme side, ikke-aktive varianter, tomme sider med
  neste-side-flagg og ikke-fremadgående cursor avvises før sideinnskriving.
- Shopify API-versjon i svarheader kontrolleres når den er til stede. Uventet
  fall-forward behandles som feil; ingen ufullstendig side lagres.

`processedCount` er antall behandlede varianter, ikke unike Shopify-produkter.
Totalantall/prosent konstrueres ikke. `reconciledCount` er eksisterende SQLs
antall poster avstemt som inaktive, inkludert allerede inaktive poster; UI
omtaler derfor ikke dette som antall nye deaktiveringer.

## Databevaring og migrasjon

Ny fil: `supabase/migrations/20261130200724_catalog_sync_operations.sql`.
SHA-256 ved validering:
`fb4de514e1be5b78ee032720636a1a9d82ce3e9bebb6cf577b67ecc499c4eddd`.

Kun to additive RPC-er:

- `get_shopify_catalog_status_v1()` leser privat kjørestatus og siste suksess.
- `claim_shopify_catalog_run_v2(uuid,boolean,text)` kontrollerer forventet
  kjøring og delegerer til eksisterende claim, inkludert backfill-sperren.

Begge har tom search_path og EXECUTE kun til service_role (og eier).
SECURITY DEFINER trengs for de eksisterende private kjøreobjektene; HTTP-ruten
autoriserer aktiv admin før RPC. Ingen direkte klienttilgang til private tabeller.
Ingen nye tabeller, produktkolonner, RLS-endringer eller omskriving av historiske
migrasjoner. Katalogskriver, deaktiveringssperrer og fysisk lagerlogikk er uendret.

Eksisterende `product_status:active` omfatter aktive produkter uavhengig av
nettbutikkpublisering. SKU er valgfri, og variant-ID er koblingsnøkkelen.
Arkiverte/slettede varianter mangler i full traversal og håndteres av eksisterende
sluttavstemming. Positiv fysisk beholdning og øvrige aktive avhengigheter
blokkerer hele sluttavstemmingen; historikk alene blokkerer ikke.

## API 2026-10 og avgrensning

Standardversjonen forblir 2026-04. Ny, valgfri `SHOPIFY_CATALOG_API_VERSION`
overstyrer bare katalogklienten; eksisterende `SHOPIFY_API_VERSION` brukes som
fallback. Ingen miljøvariabler er endret. Tillatte versjoner er 2026-04/2026-10.
Viper og Lagersalg beholder sine eksisterende klienter og versjonsvalg.

Shopify dokumenterer `ProductVariant.barcodes` i 2026-10 som en paginert
connection, og legacy `barcode` er deprecated. Pakke 2 leser ingen strekkoder.
Lesetest 30.11.2026 kl. 21:30 norsk tid bestod mot den registrerte butikken
`245830-2.myshopify.com` og konfigurert lokasjon `85909340466`: to katalogsider,
40 varianter, fire GraphQL-spørringer. Faktisk katalogparser og nested collections
ble brukt. Responsheader bekreftet 2026-10; andre side hadde ingen overlappende
variant-ID-er. Shop-identitet, taggfelt og schemaets `ProductVariantBarcodeConnection`
ble bekreftet. Tilkoblingen har read_products, read_inventory og read_locations.
Ingen synkjobb, logging til database eller annen dataskriving ble utført.
Bevis: `coverage/catalog-sync/api-2026-10-read.json`.

Dette er en avgrenset kontrakttest, ikke full katalogakseptanse på 2026-10.
Separat collection-fortsettelse ble ikke utløst av disse produktene; denne er
syntetisk testet. Barcodes ble kun kontrollert i skjemaet, ikke importert.
Katalogens versjon kan senere velges med egen override uten å endre Viper,
Lagersalg eller øvrige Shopify-klienter. Ingen miljøvariabel ble endret nå.

Kilder kontrollert 30.11.2026:

- https://shopify.dev/changelog/posts/product-variant-barcode-is-being-replaced-by-barcodes
- https://shopify.dev/changelog/release-notes/2026-10
- https://shopify.dev/docs/api/admin-graphql/2026-10/objects/ProductVariant
- https://shopify.dev/docs/api/admin-graphql/2026-10/queries/productVariants
- https://shopify.dev/docs/apps/build/apis/graphql-admin/rate-limits

### Vurdering av tagger

Anbefaling: et eget avgrenset tillegg, ikke innbaking i denne ferdig testede
motorleveransen. Tags er lesbare på 2026-10, men dagens writer og produkt-RPC
lagrer/filtrerer dem ikke. Klientfiltrering av én produktside ville være feil.

Minste riktige løsning er tagger på kanonisk Shopify-produktinnhold, med null
som ukjent og tom array som observert uten tagger, samt eget observasjonstidspunkt.
Skriveren må lagre tagger atomisk med side/checkpoint, bevare dem ved replay og
ikke tolke payload fra eldre klient som sletting. En ny versjon av produktleseren
kan filtrere eksakt tagg før paginering og totaltelling; gammel signatur beholdes.
UI trenger ett filter og tydelig ukjent status frem til separat godkjent synk.
Test taggendring/fjerning, gammel payload, replay, flere varianter og treff utenfor
første side. Ingen tilbakefylling eller ekstra synk er utført.

`lagersalg`, `nettsalg` og `b2b` er kun organisering. De skal aldri inngå i Viper,
ordreimport, plukkbarhet eller lager-RPC-er. Dette krever ikke Pakke 3-strekkoder.
Ingen webhooks nå. Etter separat godkjenning kan eksisterende Cron bruke samme
motor og leases. Vurder intervall ut fra faktisk kjøretid, og la uferdig kjøring
fullføres før neste fulle kjøring. Webhooks krever senere deduplisering og kan
ikke erstatte full sluttavstemming alene.

Shopify-paginering er ikke et punkt-i-tid-snapshot av hele butikken. Endringer
under en lang/avbrutt kjøring kan kreve en ny full kjøring etterpå. Ikke slett
checkpoints eller omgå blokkert sluttavstemming for å løse dette.

## Verifisering

- 647 automatiserte tester bestått, 0 feilet. Inkluderer Pakke 1, 1 260 varianter
  gjennom syv bolker, aktive upubliserte produkter, manglende SKU, avvisning av
  ugyldige sider, throttling/429, delvise GraphQL-feil, recovery og tilgang.
- TypeScript og produksjonsbygg bestått. Bygget krever tilgang til eksisterende
  Google Geist-fonter; sandkassens fontnedlasting feilet, samme bygg bestod med
  nettverkstilgang. Ingen kodeendring var nødvendig for fontene.
- Full lint: 0 feil, 7 advarsler (tidligere 1 feil og 14 advarsler).
  Testhjelperens reserverte `module`-navn er rettet uten endrede forventninger.
  Ubrukt import, løse any-typer, ikonoppretting og funksjons-/hookavhengigheter
  er rettet avgrenset. Ingen nye eslint-unntak er lagt til.
  Gjenstående: SnakeNav mount/cache-effekt (1), lokasjonssidenes eksisterende
  lasting fra effekter (2), SnakeBoard lasting (1), og tre img-anbefalinger
  (etikett-QR, lokasjons-QR og innloggingsbilde). QR-bilder beholdes for ikke å
  endre utskrift; bred ombygging av effekter/bilder er utenfor motorpakken.
  De to tidligere dependency-advarslene på lokasjonssiden er borte; analysatoren
  synliggjør nå set-state-in-effect for samme lasting. Dette er ikke null advarsler.
- Lokal PostgreSQL 17, fast mål `snake_phase2a_test_catalogfresh`, loopback
  55433, system-ID 7705827962930311860 og datakatalog verifisert med eksisterende
  guard før skriving. Migrasjon og syntetisk fixture kjørt i rollback-transaksjon.
  Start/resume, lease, stabil UUID ved endret SKU, fullføringsreplay, siste
  suksess etter ny feil, restlagerblokkering, atomisk avstemming, beholdning,
  historikk og RPC-rettigheter bestod. Originale testdata og bevis beholdt.
- To samtidige PostgreSQL-økter: ny manuell claim blokkerer både manuell og
  Cron-claim via samme lås. Alle transaksjoner rullet tilbake.
- Syntetisk nettlesertest av faktisk komponent: tomtilstand, stopp etter bolk,
  pause over omlasting, eksplisitt resume, automatisk fortsettelse innen manuelt
  startet kjøring, fullføring, blokkert avstemming, utløpt lease, statusfeil og
  feil uten automatisk POST-retry. Mobilbredde 390 px uten horisontal overflyt.
  Dette var ikke en innlogget ende-til-ende-test mot produksjon.

Siste bevis i ignorert `coverage/catalog-sync/`, `coverage/package2-tests-final.log`,
`coverage/package2-lint-final.log`, `coverage/package2-ts-final.log` og
`coverage/package2-build-final-review.log`. Rollback-kjøring
`7f36b1f8-bc68-43f1-956c-e1a3ff97b351` og tosesjonskjøring
`concurrency-cdc936d5-0e4f-46de-910d-7e0919956571` bestod med uendret lokal førtilstand.
To tidlige isolerte tester avdekket helper-navnekollisjon og likt starttidspunkt
i én transaksjon. Eget testschema og deterministisk prioritering av uferdig kjøring
rettet dette; feilbevis og opprinnelig testtilstand er bevart.

Kjør hele den automatiserte suiten med eksplisitte `*.test.ts`, `*.test.mjs` og
`*.test.js`-filer. Ikke bruk `*test.mjs`: det inkluderer operative scripts som
venter på separat input/execute-flagg og er ikke unit-tester.

## Filer i leveransen

Produksjon:

- `app/api/shopify/sync-products/route.ts`
- `app/components/products/CatalogSyncAdmin.tsx`
- `app/components/products/useProductsActions.ts`
- `app/products/page.tsx`
- `lib/shopify/catalog-api-version.ts`
- `lib/shopify/catalog-source.ts`
- `lib/shopify/sync-engine.ts`
- `lib/shopify/sync-products.ts`
- `lib/shopify/sync-status.ts`
- Små lint-rettinger: `app/components/SnakeNav.tsx`,
  `app/components/activity/ActivityItemCard.tsx`, `app/locations/[code]/page.tsx`,
  `lib/log-activity.ts`, `lib/shopify/shopify-admin.ts`.
- Migrasjonen ovenfor.

Tester/verktøy:

- `lib/shopify/catalog-source.test.ts`
- `lib/shopify/sync-engine.test.ts`
- `lib/shopify/sync-recovery.test.ts`
- `lib/shopify/sync-status.test.ts`
- `tests/catalog-sync-admin.test.mjs`
- `tests/database/catalog-sync-operations.sql`
- `scripts/catalog-sync-acceptance.mjs`
- `scripts/catalog-sync-concurrency.mjs`
- `scripts/catalog-api-read-preflight.mjs` (kun eksplisitt lesetest, aldri bygg/startup)
- `tests/assistants-disabled.test.mjs` (kun testhjelpernavn)

Lokale forhåndsvisninger og genererte testbevis inngår ikke i applikasjonsleveransen.

## Anbefalt utrulling etter godkjenning

**Ingen full driftsstans eller ny vedlikeholdsregel nødvendig for denne migrasjonen.**
Den oppretter to funksjoner, uten å erstatte eksisterende kontrakter, endre tabeller
eller oppdatere data. Dagens applikasjon er kompatibel før og etter. Ingen gammel
klient får en ny usikker skrivevei. Eksisterende permanent hostname-regel beholdes.
Hold kun katalogstart/gjenopptakelse operatørmessig stengt under overgangen; hvis
dette ikke kan garanteres, bruk kort sperre av synkinngangen, ikke hele lageret.

Produksjon kontrollert lesebasert 30.11.2026: forventet Pakke 1-ledger
`20261129204816`, 65 fullførte synkjobber og ingen uferdige. Begge nye funksjonsnavn
var ledige. Eksisterende claim/get/write/complete-signaturer samsvarer med brukte
avhengigheter; public-RPC-ene har service-role EXECUTE, private implementasjoner
kun eier og tom search_path. Dette er en kontroll nå, ikke garanti for utrullingsdagen.

1. Godkjenn diff og migrasjonshash. Kontroller backup/gjenoppretting, deaktivert
   Cron og ingen aktiv synk/lease. Behold permanent hostname-sperre. Ingen versjons-
   eller nøkkelendring i dette vinduet.
2. Hold manuell synk stengt under overgangen. Kjør bare den nye additive migrasjonen
   i transaksjon med kort lock_timeout og begrenset statement_timeout; ved konflikt
   stopp, ikke tving. Verifiser ledger, RPC-definisjoner og service-only-rettigheter.
   Gammel applikasjon virker fortsatt mot utvidet schema.
3. Commit/push/deploy godkjent applikasjon. Ny applikasjon krever de to nye RPC-ene;
   den skal derfor ikke aktiveres før migrasjonen. Verifiser READY og aliaser.
4. Innlogget, lesebasert admin-kontroll av status og tilgangsavvisning for øvrige
   roller. Sammenlign lager-/historikkfingeravtrykk. Ikke start synk bare ved å
   åpne produktsiden. Gamle tomme POST-er mot ny applikasjon avvises med 400.
5. Separat godkjent manuell full synk: før-/etterkontroll av produktidentiteter,
   beholdning og historikk; avklar eventuelle deaktiveringsblokkeringer uten bypass.
6. Cron og katalogens 2026-10-valg aktiveres bare etter separate beslutninger. Pakke 3 starter
   først etter gjennomgang og godkjenning av Pakke 2.

Ved feil: stopp nye synkforsøk, behold checkpoints og logger. Additiv migrasjon
kan ligge mens applikasjonen rulles tilbake til Pakke 1; den gamle motoren er
uendret. Unngå blind SQL-replay, sletting av kjøringer eller full databaserestore
som første tiltak. Faktisk gjenoppretting krever kontrollert eget vindu.
