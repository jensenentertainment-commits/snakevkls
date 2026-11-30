# Snake V1.1 Pakke 1 – utrullingsgrunnlag

Dato: 30.11.2026. Kun lokal klargjøring er gjennomført. Commit, push, produksjonsmigrasjon, deployment og Vercel-regler krever godkjenning.

## Lokal sluttkontroll

- 636 automatiserte tester består, ingen feilede tester. De to foreldede forventningene er korrigert: innholdskomponenter kan brukes innenfor AppRouteShell, og deaktivert Børre Pro videresender til Lager før den historiske Arne-videresendingen.
- TypeScript og produksjonsbygg består. Målrettet lint for Pakke 1: ingen feil eller advarsler. Dette er ikke en påstand om lint-status for alle øvrige moduler.
- 24 SQL-kontroller består i en tilbakerullet transaksjon. Fem samtidighetskontroller består, inkludert deduplisering, utilstrekkelig beholdning, samtidig antallskorrigering og endret lokasjon. Testmålets førtilstand og opprinnelige RPC-definisjon ble gjenopprettet og sammenlignet.
- Isolert mål: `snake_phase2a_test_catalogfresh`, 127.0.0.1:55433, system-ID `7705827962930311860`. Ingen produksjonsdata er brukt til skrivetester.
- Bevis: `coverage/operational-quality/regressions-20261130.log`, `lint-20261130.log`, `build-20261130.log`, `rollback-test-12390081-1b86-402f-852c-d1c1afabea57/result.json`, `concurrency-804eec43-f688-4fb4-802f-bb6522b74573/result.json`.
- Den lokale klyngen måtte startes normalt. Et testkjørerforsøk stoppet før migrasjon på feil SQL-avgrenser; denne ble rettet, og hele samtidighetskjøringen bestod deretter. Tidligere bevis er bevart.

## Migrasjon og kompatibilitet

Kun `20261129204816_operational_product_quality.sql` skal kjøres. Filen er ennå ikke produksjonsinstallert; den lokale kandidaten er oppdatert og testet på nytt.

SHA-256: `845156bd0a317065938d230c2c0636c92da56b9303b7a74fef8faa19d6aac9a9`.

Migrasjonen oppretter produktleseren `read_product_page_v1`, operasjonstabellen `manual_inventory_operations` med RLS og `withdraw_inventory_v1`. Bare service_role får de nye RPC-rettighetene; rutene beholder eksisterende aktiv-bruker- og rollekontroll. Eksisterende beholdning/historikk omskrives ikke. Pakke A/B-plassering og telling endres ikke.

Den eksisterende `apply_stock_movement` beholder signatur, rettigheter og bevegelses-/aktivitetslogikk, men avviser nå `expected_quantity IS NULL` før skriving. HEAD-versjonen av gammel produktuttaksrute sender nettopp null. Ny uttaks-RPC sender beholdningen fra den låste lagerposten. `app/api/locations/update-quantity/route.ts` sender allerede forventet antall og er fortsatt kompatibel. Ingen andre aktive applikasjonskallere er funnet.

Ny app krever ny migrasjon. Gammel app kan fortsatt lese, men gammel manuell uttaksflyt skal feile lukket etter migrasjonen. Dette er tilsiktet, ikke en anledning til å gjenåpne den gamle kontrakten.

## Gamle deployments

Databasesperren dekker RPC-baserte gamle uttak. Git-versjon `06736e4` viser også en eldre implementasjon som oppdaterte `inventory` direkte med service-legitimasjon. Den omgår RPC-en; vi kan derfor ikke hevde at RPC-sperren alene sikrer alle gamle deployments. En bred trigger/protokoll for alle lageroperasjoner innføres ikke i denne pakken.

Anbefalt tillegg ved utrulling: prosjektomfattende Vercel WAF-regel `Hostname / Is not any of / <verifiserte produksjonshostnavn> / Deny`, uten environment- eller metodebegrensning. Ikke bruk vilkårlig klientheader eller en bred Bypass-regel. Dette sperrer også Preview-/branch-URL-er inntil en separat, trygg previewstrategi er godkjent. Verifiser først hvilke hostnavn som faktisk skal beholdes, og at de peker til ny deployment. Historiske aliaser skal ikke være i tillatt-listen.

Kontroller bypass-regler og test faktiske gamle URL-er etter aktivering, både vanlig side og relevant API med en ugyldig, ikke-muterende forespørsel. Ingen gammel URL skal nå applikasjonsruten. En 401 fra appen er ikke bevis på WAF-sperre. Ved manglende dekning: behold vedlikeholdssperren og avklar eksplisitt sletting av konkrete gamle deployments. Ingen sletting eller WAF-endring er utført nå.

Grunnlag: https://vercel.com/docs/vercel-firewall/vercel-waf/rule-configuration . Faktisk aktiv WAF-konfigurasjon og deployment-liste må verifiseres i utrullingsvinduet; de er ikke kontrollert på nytt i denne lokale sluttkontrollen.

## Uavklarte uttak

Operasjons-ID og payload lagres før forespørselen sendes, med nøkkel per bruker og produkt i nettleseren. Serveren dedupliserer varig og avviser endret payload/aktør for samme ID. Dobbelklikk sperres umiddelbart.

Nettverksfeil, ukjent serversvar, ugyldig suksessvar og 30-sekunders klient-timeout beholder samme operasjon. Timeout betyr ikke rollback. Etter omlasting brukes «Kontroller samme uttak», med låste inndata, og nøyaktig samme forespørsel sendes igjen. En bekreftet transaksjonsavvisning gir mulighet for korrigering. Lokal lagringsfeil stopper sendingen.

Ikke tøm nettleserlagringen eller start et erstatningsuttak på en annen enhet mens utfallet er uavklart. Ved mistet lokal lagring må administrator kontrollere operasjonstabellen, lagerbevegelsen og aktivitetshistorikken før et nytt uttak. Dette er en manuell avviksprosedyre; vi bygger ikke en ny avstemmingsmodul. Uavhengige operasjons-ID-er regnes som separate uttak, og konkurrerer om tilgjengelig beholdning.

## Godkjenningspliktig gjennomføring

1. Frys filmanifest/hash, commit bare Pakke 1. Ingen push til master ennå: push utløser automatisk produksjonsdeploy. Kontroller riktig prosjekt og databaseidentitet, migrasjonsledger og installert gammel RPC mot kjent baseline. Stopp ved avvik.
2. Lars lukker Snake. Bekreft Cron/automatiske skrivere deaktivert. Aktiver midlertidig prosjektomfattende vedlikeholdssperre og verifiser dekning. La aktive skriveoperasjoner avsluttes; kontroller sesjoner/jobber. Data API behøver ikke automatisk stenges dersom alle faktiske skrivere er stoppet; ved uavklart direkte skriver stoppes vinduet.
3. Verifiser en tilstrekkelig fersk, kryptert backup med kjent restore-mulighet. Ta ny med etablert metode dersom det finnes nyere lagerdata som ellers ville gå tapt. Bevar ledger, RPC-definisjoner/grants og førverdier for beholdning, plasseringer, bevegelser og telledata. Ikke anta at en historisk backup dekker dagens data.
4. Installer kun navngitt migrasjon i én transaksjon med korrekt ledger-identitet `20261129204816`. Ingen automatisk kjøring av andre ventende migrasjoner. Kontroller RPC-signaturer, grants, RLS og uendrede førverdier. Ved feil: rollback og stopp.
5. Push/deploy samsvarende app. Behold vedlikeholdssperren til riktig commit er READY og produksjonsaliasene peker dit. Installer/verifiser den permanente sperren for andre hostnavn før vedlikeholdsregelen fjernes.
6. Lesebasert produksjonskontroll: innlogging og faktiske tilgjengelige roller, produkter over sidegrensen, globalt søk/filter/sortering, samlet beholdning/plasseringer, ukjent/null/utdatert Shopify-observasjon, begge plasseringsdialogene, uttaksdialogens valg og tilgang. Ingen reelle uttak eller plasseringer for testing. SQL-skriveatferd er verifisert isolert; eventuell produksjonsskrivetest krever eget omfang.
7. Bekreft igjen uendrede lager-/telledata og ingen uventede runtime-feil. Åpne manuelt. Cron, Viper-import og øvrige funksjonsbrytere forblir som før. Rapporter rolleøkter som ikke var tilgjengelige, uten å fremstille mocks som innlogget kontroll.

## Feil og gjenoppretting

Før migrasjonscommit rulles hele migrasjonen tilbake. Etter vellykket migrasjon og feilet deploy beholdes schema og databasesperre; reparer appen fremover. Ved nødvendig tilbakeføring kan forrige app brukes med manuelle uttak stengt, aldri med den usikre RPC-kontrakten gjenåpnet. Behold operasjonstabell og bevegelseshistorikk, slik at retry ikke kan trekke på nytt.

Full databaserestore er siste utvei og krever separat beslutning. Etter nye produksjonsskrivinger kan en eldre backup ikke gjenopprettes ukritisk: nyere operasjoner må først bevares og avstemmes. Ingen automatisk restore, migrasjonsgjentakelse eller ny operasjons-ID ved ukjent utfall.

Lokale kontroller er grønne. Før gjenåpning gjenstår miljøkontrollene over, særlig faktisk WAF-dekning og backupens aktualitet; dette er utrullingsporter, ikke allerede verifiserte produksjonsforhold.
