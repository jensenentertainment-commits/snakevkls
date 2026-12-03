# Pakke 4 – individuelle rettigheter og produksjonsklarhet

## Effektiv tilgang

| Lokal prøve | Registrere | Lese innkjøpspris | Endre innkjøpspris | Administrere brukere |
| --- | --- | --- | --- | --- |
| Aktiv admin, før → etter uten tildeling | Ja → ja | Ja → ja | Ja → ja | Ja → ja |
| Aktiv warehouse, før → etter uten tildeling | Ja → ja | Nei → nei | Nei → nei | Nei → nei |
| Aktiv user, før → etter uten tildeling | Nei → nei | Nei → nei | Nei → nei | Nei → nei |
| Aktiv user, alle tre individuelle rettigheter | Nei → ja | Nei → ja | Nei → ja | Nei → nei |
| Samme user etter tilbakekall av kostskriving | Ja → ja | Ja → ja | Ja → nei | Nei → nei |
| Samme user etter tilbakekall av alle rettigheter | Ja → nei | Ja → nei | Ja → nei | Nei → nei |
| Inaktiv konto | Nei → nei | Nei → nei | Nei → nei | Nei → nei |

Tabellen gjelder Pakke 4 og eksisterende brukeradministrasjon. Øvrige modulvakter og rollepolicyer forblir som før. Kostlesing og kostskriving gjelder data innenfor registreringsflyten. Endring av kost på eksisterende produkter inngår i senere avklaring. En fjernet rettighet gjelder for nye forespørsler og for neste kontrollerte steg i et pågående oppdrag. Et eksternt kall som allerede er sendt kan fortsatt fullføres og må avstemmes.

## Lokal verifikasjon

- PostgreSQL-test av rollegrunnlag, inaktiv profil, individuell tildeling, tilbakekall, samtidig redigering med gammel verdi, audit, direkte RPC-er og avvisning av uautorisert tabelltilgang.
- Innlogget nettleserprøve med ordinære Snake-sider, syntetiske testidentiteter via lokal Auth/Data API-fixture, faktiske Next-ruter og PostgreSQL. En user fikk 403 før tildeling og ved forsøk på å administrere rettigheter. Registrerings-API ble tilgjengelig etter tildeling. Tilbakekall av kostskriving stoppet et ventende kostoppdrag. Etter tilbakekall av kostlesing ble kost utelatt fra svaret; tilbakekall av registrering stengte API-et igjen.
- Lokale regresjonsprøver for hurtig- og fullregistrering bestod, inkludert katalogkonflikter, avstemming, bilder, etiketter og bevart lager. Produksjonsbuild og TypeScript bestod i kildekopi. ESLint rapporterte 0 feil og 7 eksisterende advarsler. Kildesuiten bestod 670 tester etter normalisering av linjeslutt i den midlertidige testkopien for én eksisterende tekstbasert test.
- [Før tildeling](../output/permissions/bruker-for-tildeling.png) og [etter tildeling med endringslogg](../output/permissions/bruker-etter-tildeling.png).

## Før produksjonssetting

1. Bygg separat Pakke 4-kandidat fra deployet 3C-baseline. Avgrens diff til godkjent Pakke 4 og denne rettighetsendringen. Verifiser eksisterende 3C-, Cron-, AI- og hostnamesperrer. Ekskluder testkontoer, skjermbilder, testdatabase og utviklingshemmeligheter.
2. Kontroller faktisk produksjonsledger og grants lesebasert. På produksjonslik kopi kjøres Pakke 4-migrasjonene `20261202090000` til `20261202090300` etterfulgt av den additive `20261202100000`. Bruk eksplisitt klient-UTF-8, kort låsegrense, transaksjon og checksum. Bekreft fersk testgjenopprettbar AES-256-backup med lik SHA-256 på USB. Registrer kontrollsummer for produktidentiteter, beholdning, lokasjoner og historikk før og etter. Verifiser tomme individuelle tildelinger, private tabeller og egne/admin-avgrensede RPC-er. Kontroller rollebaseline, inkludert eksisterende policyer direkte mot Data API.
3. Implementer og godkjenn separat produksjonstilpasset transport før aktivering. Dagens registrering krever utviklingsmodus og loopback både i appen og i databasens registreringsvakt. Bind en avgrenset databaseidentitet til riktig produksjonsdatabase, og les effektive rettigheter fra samme autoritative database som brukersesjonene. Hold eksplisitte server- og databasesperrer avslått ved deploy og verifiser dem med innloggede negative kontroller. Testet lokal fixture trenger tilsvarende testprofiler og tildelinger på begge sider når Auth og registreringsdatabase kjører adskilt.
4. Klargjør dedikert produksjonsapp på Shopify Admin GraphQL `2026-10`. Bekreft butikk-ID, `read_products`, `write_products`, `write_files`, faktiske produkt- og filoppslag og tilgang til innkjøpspris. Bekreft registreringsmetafelt, kanalautomatiseringer og eksklusivt katalogvindu for en senere pilot. Verifiser direkte binæropplasting fra godkjent origin, inkludert CORS/CSP, utløpt mål og gjenforsøk med samme filidentitet. Hold mediefiler ute av Vercel-funksjonene.
5. Etter egen godkjenning, bekreft konto-ID-ene til Stein og Kenneth og tildel via Snake med audit. Godkjenn aktivering og konkret produksjonspilot separat. Behold MVA, Zettle og fysisk utskrifts-/skannerakseptanse som [egne driftskontroller](./package-4e-mva-zettle-acceptance.md).
