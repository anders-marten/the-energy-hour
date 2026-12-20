# the-energy-hour

Webbplatsen och musikspelaren för The Energy Hour, live på [the-energy-hour.com](https://the-energy-hour.com). Sajten har 64 spår med egen spelare, berättelser, sångtexter, releasefakta och anonyma lyssnarsiffror. Den är byggd som en statisk sajt utan ramverk och fungerar som en webbapp på mobilen, även från hemskärmen på iPhone.

## Innehåll

- [Kom igång](#kom-igång)
- [Teknikstack](#teknikstack)
- [Projektstruktur](#projektstruktur)
- [UI/UX: arbetet hittills](#uiux-arbetet-hittills)
- [Infrastruktur](#infrastruktur)
- [Lagring, skalbarhet och kostnader](#lagring-skalbarhet-och-kostnader)
- [Roadmap](#roadmap)
- [Kända brister och teknisk skuld](#kända-brister-och-teknisk-skuld)
- [Drift och resurser](#drift-och-resurser)

## Kom igång

```sh
npm ci
npm run dev
```

`npm run dev` och `npm run build` hämtar först `playlist.json` och `lyrics/` från media-bucketen (`scripts/fetch-playlist-data.js`) in i `public/`, där de är gitignorerade - de behövs lokalt bara för de SEO-genererade statiska blocken (`index.html`, `dist/tracks/<slug>/`). Appen i webbläsaren hämtar samma data direkt från media-bucketen vid varje sidladdning i stället för från sajtens egen `dist/`, så en ny eller ändrad låt syns utan ett nytt bygge - se `MEDIA_BASE` i `src/app.js` och [Publicering](#1-uppladdning-av-låtar) under Roadmap.

Produktionsbygge och förhandsvisning av `dist/`:

```sh
npm run build
npm run preview
```

`npm run build` gör tre saker i tur och ordning:

1. `scripts/generate-seo-content.js` skriver låtlistan, About-avsnittet, versionsraden och JSON-LD in i `index.html` utifrån `public/playlist.json`. De genererade blocken i `index.html` ska därför inte redigeras för hand. Ändra generatorn eller spellistan i stället.
2. `vite build` bygger sajten till `dist/`. JS och CSS får en hash i filnamnet.
3. `scripts/generate-site-files.js` skriver en sida per spår (`dist/tracks/<slug>/index.html`), `sitemap.xml` och `llms.txt`. Skriptet lägger också till commit-hashen på versionsraden.

En push till `main` bygger och driftsätter sajten automatiskt (se [Infrastruktur](#infrastruktur)).

### Bygg lokalt från en artistprofil

Starta den lokala adminstacken, kör adminmigrationerna och publicera en låt för testartisten. Bygget hämtar artistens profil från lokal PostgreSQL och spellistan från den lokala mediabucketen. Trakks-artister byggs under artistens slug, exempelvis `https://trakks.org/testartist/`. The Energy Hour byggs fortsatt på roten av `https://the-energy-hour.com`.

```sh
npm --prefix admin ci
ARTIST=testartist npm run build:profile
ARTIST=testartist npm run preview
```

Använd artistens slug i `ARTIST`. `ARTIST_PROFILE_DATABASE_URL` kan peka på en annan testdatabas. Vid byte av mediabucket kan `PLAYLIST_DATA_BASE_URL` och `VITE_MEDIA_BASE_URL` anges för bygget respektive webbläsaren. Profilbygget skriver samma genererade filer som `npm run build`, inklusive `index.html` och `public/manifest.webmanifest`.

De första byggmålen är The Energy Hour (`the-energy-hour`) på `the-energy-hour.com`, Hjalmar (`hjalmar`) under `trakks.org/hjalmar/` och FUNKMA (`funkma`) under `trakks.org/funkma/`.

Aktivera sajten i artistprofilen som superadmin när den har en spellista. Byggmatrisen läser aktiverade artister från databasen. Nya artister är avstängda vid skapande om du lämnar rutan tom. Migration `011` aktiverar The Energy Hour, Hjalmar och FUNKMA om deras profiler redan finns.

Prova byggurvalet lokalt med `npm run --silent build:select -- push`. För schemalagd kontroll, kopiera föregående byggens `dist/content-version.txt` till `<katalog>/<slug>/content-version.txt` och kör `npm run --silent build:select -- schedule <katalog>`. Kontrollen läser aktuell spellista och låttexter för varje aktiverad artist från den lokala mediabucketen. För Trakks-artister ingår även databasprofilen i fingeravtrycket. En saknad versionsfil väljer det första bygget för den artisten. Använd `TEH_PLAYLIST_MODE=prefixed` när den lokala The Energy Hour-spellistan ligger under artistprefixet.

GitHub Actions kör samma urval som en byggmatris. The Energy Hour jämförs med den publicerade sajtens `content-version.txt` och använder sin befintliga deploydestination. Trakks-artisterna sparas som separata byggartefakter. Innehållskontrollen jämför med den publicerade `content-version.txt` för respektive artist. Innan flödet tas i drift behöver GitHub-miljön `production` en skrivskyddad `ARTIST_PROFILE_DATABASE_URL` med läsrätt till artistprofilerna, plus `STATS_DATABASE_CA` för TLS. Aktiverade profiler och deras spellistor måste finnas i byggets datakällor.

## Teknikstack

| Del | Val | Kommentar |
| --- | --- | --- |
| Frontend | HTML, CSS och JavaScript utan ramverk | Appkoden finns i `src/app.js`, `src/listening-stats.js` och `src/styles.css`. Inga beroenden i webbläsaren. |
| Bygge | Vite 7 | Bygger JS och CSS med hash i filnamnet. Inga andra plugins. |
| Genererat innehåll | Node-skript i `scripts/` | Statisk HTML för låtlistan, sidor per spår, JSON-LD, sitemap och `llms.txt`, för sökmotorer och AI-crawlers. |
| Data | Media-bucketen (`playlist.json`, `lyrics/`) | Appen hämtar detta direkt från media-bucketen vid varje sidladdning (`src/app.js`), och bygget hämtar en kopia till `public/` för de SEO-genererade statiska sidorna (`scripts/fetch-playlist-data.js`). Beskrivet av `public/playlist.schema.json`; bygget kontrollerar inte filen mot schemat. |
| Ljud | Egen spelare på ett delat `<audio>`-element | AAC/MP3-filer på `media.trakks.org` (äldre länkar: `media.the-energy-hour.com`). Ingen SoundCloud-widget. |
| Hosting | Scaleway Object Storage och Edge Services | Två buckets: sajten och ljudfilerna. |
| Lyssnarsiffror | Scaleway Serverless Function (Node 24) och PostgreSQL 16 | Koden ligger i `stats/`, data i databasen `energy_hour` på den delade instansen `ungap-live-db`. Se [Lyssnarsiffror](#lyssnarsiffror). |
| DNS och apex | AWS Route 53 och AWS CloudFront | CloudFront ligger framför Scaleway för att apexdomänen ska fungera. |
| Infrastruktur som kod | OpenTofu (`deploy/infra`) | Scaleway-resurserna, inklusive stats-funktionen och dess databas. CloudFront och DNS ligger i en äldre CDK-stack. |
| CI/CD | GitHub Actions (`.github/workflows/deploy.yml`) | Testar och driftsätter stats-funktionen, bygger sajten, synkar till bucketen och tömmer båda CDN-cacharna. |
| Ljudverktyg | Python (`scripts/encode-audio.py`, `scripts/upload-audio.py`, `scripts/upload-images.py`) | Kodar masterfiler och laddar upp ljud, omslag och tumnaglar manuellt. |

## Projektstruktur

```text
index.html                  Sidans skal; låtlistan m.m. genereras in i den
src/app.js                  Spelare, Discover, gester och spellistelogik
src/listening-stats.js      Lyssningshändelser och hämtning av lyssnarsiffror
src/styles.css              All stil: smal layout under 900 px, två kolumner från 900 px
public/playlist.json        Spåren: titel, texter, länkar, ljudfil, release (hämtad från media-bucketen, gitignorerad)
public/playlist.schema.json Schema för spellistan
public/lyrics/              Sångtexter som UTF-8-text (hämtad från media-bucketen, gitignorerad)
public/images/              Logotyper och appikoner (omslag och tumnaglar ligger i media-bucketen)
public/manifest.webmanifest Webbappens namn och ikoner
scripts/                    Generatorer (Node), ljudverktyg (Python) och scripts/legacy-*/ (källan för spellista, texter, omslag innan adminläget kan publicera dem)
stats/                      Serverless-funktionen för lyssnarsiffror, migreringar och tester
deploy/infra/               OpenTofu för Scaleway (stats.tf för lyssnarsiffrorna)
.github/workflows/          Deploy
```

Layouten styrs av container queries på `#teh-mobile-preview`. Under 900 px gäller mobillayouten, och flera beteenden gäller bara i stående läge. Från 900 px används en tvåkolumnslayout.

## UI/UX: arbetet hittills

Sajten började i april 2026 som en enkel låtsida med inbäddad SoundCloud-spelare. Den har sedan vuxit till en mobilanpassad musikapp. Designen har tagits fram iterativt: Anders skickar skärmdumpar med önskade ändringar, varje ändring byggs och kontrolleras i 375 px och 1280 px och testas sedan på iPhone efter deploy. Nedan beskrivs de viktigaste utmaningarna och hur de lösts.

### Från SoundCloud-widget till egen spelare

**Problem:** På iPhone startade det första trycket på play ofta ingenting. Safari tillåter bara ljud som startas direkt i användarens tryck. SoundCloud-widgeten är en iframe som styrs med `postMessage`, och när den hade laddat klart hade tillståndet för trycket redan gått ut.

**Lösning:** Alla 64 spår kodades om (AAC 256 kbps från förlustfria masterfiler där sådana fanns) och läggs i en egen bucket. Spelaren är ett enda delat `<audio>`-element, och `play()` anropas direkt i klickhanteraren. SoundCloud finns kvar som länk under Info. Detaljer finns i `AUDIO_PLAYER_INVESTIGATION.md` och `SCALEWAY_AUDIO_MIGRATION_PLAN.md`.

### Mobilspelaren

Målet har varit en spelare som känns som en app, med så lite ytor som möjligt som tävlar om platsen.

- **Kontrollpanel:** Footern blev en flytande panel med rundade hörn och en ljusare färg, så att den sticker ut mot listan. "Discover the story" står under titeln på låten som spelas, i stället för som en knapp under omslaget. Det tydliggör att berättelsen hör till just den låten. Ett tryck på panelen öppnar och stänger Discover.
- **Discover som kort:** Discover-panelen och kontrollpanelen bildar ett enda kort. Kortet växer upp ur panelen och krymper tillbaka ner i den. Överkanten styrs av en registrerad CSS-egenskap (`@property --sheet-top`) som både beskär kortet och flyttar innehållet. Därför följer innehållet med fingret när kortet dras ner, i stället för att beskäras uppifrån.
- **Löpande text i stället för flikar:** På mobil visas Story, Lyrics och Info som en löpande text med rubriker, som skrollar för sig. Desktop behåller flikarna. Båda bygger på samma HTML, och CSS väljer visning efter bredd.
- **Fast omslag:** Omslaget ligger överst i 2/3 höjd medan listan skrollar in under det. Ett drag nedåt öppnar det till full höjd. Listan följer med, titeln och toningen försvinner så att omslaget syns oförändrat, och när man släpper fjädrar det tillbaka. Spelarkontrollerna på omslaget togs bort eftersom panelen redan har dem. Långa titlar får högst två rader.
- **Kompakt låtlista:** Raderna gick från 116 px till 69 px, med en rad beskrivning och "Discover" centrerat.

### Utmaningar som krävde felsökning

| Utmaning | Orsak | Lösning |
| --- | --- | --- |
| Listan följde inte med när omslaget drogs ut | Webbläsarens scroll-ankring höll raderna på plats när ett element ovanför växte | `overflow-anchor: none` på mobil |
| Draget på omslaget slutade fungera ibland på iPhone | iOS bestämmer redan vid fingrets första rörelse om sidan ska skrolla | Draget tas över direkt om rörelsen inte tydligt går uppåt eller åt sidan |
| Tryck på tumnaglar startade inte låten | Spolningslinjens osynliga tryckyta stack ut ovanför panelen och tog trycket | Tryckytan ligger helt inne i panelen, och spolningen fick en egen rad |
| Spolning före första play bröt uppspelningen på iPhone: låten startade från början och gick inte att pausa | Safari laddar inte ljudet förrän play, och ett avbrutet `play()` gav appen fel uppfattning om läget | Spolningslinjen är låst tills låten har börjat spela. Play och paus utgår från `audio.paused`, inte en egen flagga |
| Blå ram runt stängpilen när Discover öppnades i Safari | Dialogen gav fokus till första knappen | Titeln får fokus (`autofocus`, `tabindex="-1"`). Det hjälper också skärmläsare |
| Rader syntes ovanför omslaget och under statusfältet | Det fasta omslaget hade ett mellanrum till överkanten | Omslaget ligger kant i kant med överkanten och täcker ytan ovanför med sidans bakgrund |
| iPhone visade gammal kod efter deploy | `app.js` och `styles.css` hade samma namn och saknade cache-regler | Vite hashar filnamnen, och deployen sätter `immutable` på dem och `no-cache` på HTML. Versionsraden visar vilken commit som är live |
| Webbappen hette "Energy Hour" på hemskärmen | iPhone använder manifestets `short_name` | `short_name` är "The Energy Hour" |

### Arbetssätt

- Ändringar görs en i taget och kontrolleras i lokal förhandsvisning (`npm run build` och `vite preview`) i 375 px och 1280 px, utan konsolfel, innan de pushas.
- Allt som rör gester och ljud måste till sist testas på en riktig iPhone. Safari beter sig på flera punkter annorlunda än Chrome, och det har varit den vanligaste felkällan.
- Desktop har medvetet hållits stabil medan mobilen gjorts om.

## Infrastruktur

```text
Besökare
  -> Route 53 (the-energy-hour.com, www)
  -> AWS CloudFront (apex-proxy)
  -> Scaleway Edge Services (pipeline för sajten)
  -> Scaleway Object Storage (ungap-the-energy-hour-prod)

Spelaren
  -> media.trakks.org (CNAME i Scaleway DNS, deploy/infra/media-trakks.tf)
  -> Bunny pull zone trakks-media (deploy/bunny/pullzone-media.tf)
  -> Scaleway Object Storage (the-energy-hour-media)

Äldre länkar
  -> media.the-energy-hour.com (CNAME i Route 53)
  -> Scaleway Edge Services (pipeline för media)
  -> Scaleway Object Storage (the-energy-hour-media)

Lyssnarsiffror
  -> stats.the-energy-hour.com (CNAME i Route 53)
  -> Scaleway Serverless Function (namespace the-energy-hour-stats, funktion stats)
  -> PostgreSQL 16 på ungap-live-db (databasen energy_hour)
```

CloudFront finns där för att apexdomänen ska kunna ligga kvar i Route 53. Scaleway Edge Services är det egentliga ursprunget, och CloudFront kan tas bort när Scaleway kan hantera apexdomänen på ett lämpligt sätt.

### Deploy

**Ändringar i admin** bygger om sidorna utan push. När admin eller media-jobbet har skrivit en spellista, eller en artistprofil har ändrats, startar de `deploy.yml` med `content_only` (`createBuildSignal` i `scripts/artist-media.mjs`). Då byggs bara de artister vars publicerade data har ändrats, utan tester och funktionsdeploy. Räkna med några minuter. När en artist slås på eller av körs först `media-policy.yml`, som ger artisten dess mediebehörigheter och sedan startar bygget. Båda flödena körs också en gång per natt och fångar upp signaler som gått förlorade; hittar nattkörningen något lämnar den en varning.

Signalen använder `BUILD_SIGNAL_TOKEN`: en finkornig GitHub-nyckel för bara det här repot med behörigheten Actions (läs och skriv). Den sätts med OpenTofu-variabeln `build_signal_token`. När nyckeln går ut slutar signalen fungera, och ändringar syns först efter nattkörningen. Lokalt behövs den inte.

En push till `main` kör `.github/workflows/deploy.yml` med tre jobb i ordning:

**`stats-test`** körs vid varje push: stats-funktionens enhetstester, migreringarna (två gånger, den andra ska inte göra något) och databastesterna mot en tillfällig PostgreSQL 16, och en kontroll av om något under `stats/` har ändrats sedan förra pushen.

**`stats-deploy`** körs bara när `stats/` har ändrats, eller vid manuell körning (`workflow_dispatch`). Jobbet kör först nya migreringar i produktionsdatabasen med `stats/scripts/migrate.sh`, bygger sedan `function.zip` med `stats/scripts/package.sh`, laddar upp den till den befintliga funktionen och driftsätter den. Sedan väntar det på status `ready` och kör ett smoke-test: `/health`, `/stats`, ett anrop med fel ursprung (403) och ett med okänd låt (404). Smoke-testet skriver inget till databasen.

**`deploy`** driftsätter sajten efter funktionen, så att en ny spelare aldrig pratar med gammal funktionskod. Jobbet hoppas över om testerna eller funktionens deploy misslyckas.

1. `npm ci` och `npm run build` (Node 20). Bygget får `VITE_STATS_URL=https://stats.the-energy-hour.com`, vilket slår på lyssningshändelser och siffrorna under Info. Utan variabeln, till exempel lokalt, skickas och hämtas inget.
2. `dist/assets/` laddas upp med `Cache-Control: public, max-age=31536000, immutable`. Äldre hashade filer behålls, så att en sparad sida fortfarande hittar sina filer.
3. Resten av `dist/` synkas med `--delete`. HTML skickas med `no-cache` och textfiler med UTF-8.
4. Edge Services-cachen töms.
5. CloudFront-cachen töms (`/*`) via en IAM-roll som bara får göra invalideringar på den här distributionen (GitHub OIDC, bara från `main`).

Ljudfilerna ingår inte i deployen. De kodas med `scripts/encode-audio.py` och laddas upp manuellt med `scripts/upload-audio.py`, eftersom GitHub-deployern inte har åtkomst till media-bucketen. Omslag och tumnaglar laddas upp på samma sätt med `scripts/upload-images.py` och ligger i media-bucketen tillsammans med ljudet, inte i sajtens egen bucket.

Scaleway CLI är låst till en version med kontrollerad SHA-256 (`SCW_CLI_VERSION` och `SCW_CLI_SHA256` i workflowet). Byt båda tillsammans vid uppgradering.

### Lyssnarsiffror

Driftsatt 26 november 2026. Siffrorna visas under Info i Discover som "Plays: totalt · senaste 30 dagarna", med en kort integritetstext under.

**Vad som räknas.** Spelaren (`src/listening-stats.js`) startar en lyssningssession varje gång en låt laddas och när samma låt spelas om efter slutet.

- `listened-30-seconds` skickas en gång per session när låten faktiskt har spelats i 30 sekunder. Bara tid som går framåt i takt med verklig tid räknas, så spolning och paus ger ingen lyssning. Det fungerar även när `timeupdate` kommer glest på en låst iPhone.
- `completed` skickas vid `ended`, men bara om lyssningen redan har räknats.
- Händelserna skickas med `navigator.sendBeacon` som `text/plain` (ingen CORS-preflight) och innehåller bara `trackId` och `event`.

**Funktionen** (`stats/src/service.js`, startpunkt `src/handler.handle`):

| Anrop | Beteende |
| --- | --- |
| `POST /listening-event` | Kräver `Origin` från the-energy-hour.com, www eller trakks.org. Högst 1 kB. Låt-ID:t kontrolleras mot spellistorna för The Energy Hour och alla artister i `trakks.org/sitemap.xml` (sparas 10 minuter), så nya artister räknas utan ändringar här. Gör en atomisk UPSERT och svarar 204. |
| `GET /stats` | Alla spår i ett svar: `{ "tracks": { "<id>": { "total", "last30Days" } } }`. `Cache-Control: public, max-age=600` och 60 sekunders cache i funktionens minne. |
| `GET /health` | 200 om funktionen svarar. Rör inte databasen. |

"Senaste 30 dagarna" är idag plus de 29 dagarna före, räknat i kalenderdagar i Europe/Stockholm. Webbläsaren sparar `/stats` i upp till 10 minuter, så nya lyssningar syns med viss fördröjning.

**Data.** Tabellen `energy_hour.listening_daily` har en rad per spår och dag med `listens` och `completed`. Inga enskilda händelser, ID:n, cookies eller IP-adresser sparas. Begränsningen till 20 händelser per klient och 10 minuter använder en saltad hash av IP-adressen som bara finns i funktionens minne.

**Roller.** `energy_hour_owner` äger schemat och används bara för migreringar. Funktionen ansluter som `energy_hour_app`, som bara har `SELECT`, `INSERT` och `UPDATE` på tabellen. Anslutningen går över TLS med certifikatverifiering och högst en anslutning per instans. Funktionen kör som mest 3 instanser.

**Vem äger vad.** CI laddar upp och driftsätter funktionens kod. OpenTofu (`deploy/infra/stats.tf`) äger funktionens inställningar, hemliga miljövariabler, domänen, databasen och rollerna, och ignorerar koden. CI kör också migreringarna som `energy_hour_owner`. Ägarens inloggning och databasens CA-certifikat ligger som secrets i GitHub-miljön `production`, som bara släpper dem till `main`.

**Ändra koden:** pusha till `main`. Testerna körs, och funktionen driftsätts före sajten.

**Ändra databasen:** lägg en ny fil i `stats/migrations/` med ett högre nummer (till exempel `002_….sql`) och pusha. CI kör den före den nya koden.

- Varje fil körs en gång, i en egen transaktion, och registreras i `energy_hour.schema_migrations`. Går den fel rullas den tillbaka och deployen stoppas.
- Ändra aldrig en fil som redan körts. Lägg en ny i stället.
- Migreringen körs medan den gamla koden fortfarande är live, så den måste fungera med båda. Lägg till kolumner och tabeller först, och ta bort gamla i en senare migrering.
- `-v app_role` sätts till `energy_hour_app`, så att filerna kan ge funktionens roll rättigheter med `:"app_role"`.

`stats/scripts/migrate.sh` kan också köras lokalt. Utan `STATS_OWNER_DATABASE_URL` hämtar det inloggningen från OpenTofu-staten.

**Ändra inställningar eller hemligheter:** ändra `stats.tf` och kör `plan` och `apply` enligt [OpenTofu lokalt](#opentofu-lokalt).

**Lokalt.** `stats/test/db.integration.js` kör SQL:en mot en tillfällig PostgreSQL, till exempel `postgres:16-alpine` i Docker. `stats/scripts/serve-local.js` kör funktionen som en vanlig HTTP-server på port 8787. Bygg sajten med `VITE_STATS_URL=http://127.0.0.1:8787` och sätt `STATS_ALLOWED_ORIGINS=http://127.0.0.1:4173` för att testa hela kedjan i `vite preview`.

## Lagring, skalbarhet och kostnader

### Lagring

| Data | Var | Storlek (nov 2026) |
| --- | --- | --- |
| Ljud, 64 spår | Bucket `the-energy-hour-media` | ca 433 MB |
| Sajten (HTML, JS, CSS) | Bucket `ungap-the-energy-hour-prod` | under 1 MB |
| Spellista, texter, omslag och tumnaglar | Bucket `the-energy-hour-media` | under 10 MB, mest bilder |
| Lyssnarsiffror | Tabellen `energy_hour.listening_daily` på `ungap-live-db` | en rad per spår och dag, några kB per år |

Ljudet, spellistan, texterna, omslagen och tumnaglarna finns bara i media-bucketen (versionshantering avstängd). Alla spår (inklusive de 64 ursprungliga, importerade med `admin/scripts/import-legacy-tracks.js`) finns i PostgreSQL och publiceras dit av `media-job`; `scripts/legacy-covers/` ligger kvar i Git som källan för `scripts/upload-images.py` tills de faktiska bildfilerna är uppladdade, och ljudets masterfiler finns lokalt hos Anders. `playlist.json` har två skrivare - admin (en omedelbar "bearbetning pågår"-stub vid "Publicera", se [Uppladdning av låtar](#1-uppladdning-av-låtar)) och `media-job` (den färdiga posten) - som delar ett Postgres-advisory-lock runt objektets läs-ändra-skriv. Lyssnarsiffrorna ingår i instansens dagliga backup, som sparas i 7 dagar. Se [Kända brister](#kända-brister-och-teknisk-skuld).

### Skalbarhet

Sajten är statisk och serveras från CDN, så den klarar i princip hur många besökare som helst utan ändringar. Den enda dynamiska delen är stats-funktionen. Den skalar mellan 0 och 3 instanser med en databasanslutning var, och om den blir överbelastad tappas som mest lyssningshändelser. Spelaren och sajten påverkas inte. Varje besökare hämtar spellistan och en ljudfil i taget. Ljudet strömmas med `Range`-anrop, så bara det som spelas laddas ner. Det som växer med trafiken är utgående data, i första hand ljudet.

### Kostnader

Kostnaderna är små och domineras av ljudtrafiken. Grovt räknat ger AAC 256 kbps ungefär 1,9 MB per minut, så en låt som spelas klart (cirka 4 minuter) motsvarar ungefär 7–8 MB trafik.

| Post | Hur den räknas | Ungefärlig nivå |
| --- | --- | --- |
| Object Storage, lagring | Per GB och månad | Under en euro i månaden vid dagens 0,5 GB |
| Edge Services (två pipelines) | Månadsavgift per pipeline plus trafik enligt Scaleways prislista | Den största fasta posten |
| CloudFront | Utgående trafik och anrop | Bör rymmas i AWS kostnadsfria nivå (1 TB och 10 miljoner anrop per månad) vid nuvarande trafik |
| Route 53 | Per hostad zon och antal DNS-frågor | Under en dollar i månaden |
| Serverless Functions (stats) | Anrop och GB-sekunder | Bör rymmas i Scaleways gratiskvot vid nuvarande trafik: två små anrop per lyssning plus ett `/stats` per besök |
| PostgreSQL (stats) | Delar instansen `ungap-live-db` med andra appar | Ingen egen kostnad, några kB data |
| GitHub Actions | Minuter | Gratis så länge repot är publikt. I ett privat repo kostar varje påbörjad minut och jobb 0,006 USD utöver det som ingår i kontot |

Siffrorna är uppskattningar. Kontrollera Scaleways och AWS aktuella prislistor innan de används för budget. Det som framför allt kan driva kostnaderna är många fullständiga lyssningar: 1 000 lyssningar ger ungefär 7–8 GB ljudtrafik genom Edge Services. Att ta bort CloudFront-lagret skulle minska både komplexitet och antalet leverantörer.

## Roadmap

### 1. Uppladdning av låtar

**Mål:** Att lägga upp en ny låt, med ljud, omslag, texter och releasefakta, ska inte kräva terminal och Git.

**Klart (december 2026):** ett skyddat adminläge med e-post-MFA, drag-och-släpp-uppladdning med framstegsindikator, presignerade uppladdningar och server-side validering (`admin/`), och en Scaleway Serverless Job (`media-job/`) som AAC-kodar ljudet, normaliserar omslaget (och härleder tumnageln från samma bild, eller genererar ett enkelt textplaceholder-omslag om inget laddats upp), och validerar den färdiga posten mot `playlist.schema.json`. En låt skapas med bara ett server-genererat ID så fort ljudfilen väljs - titel och övrig metadata fylls i efteråt. "Publicera" gör låten synlig i appen **direkt**, i ett "bearbetning pågår"-läge, innan ljudet är färdigbearbetat; "Avbryt" tar bort ett opublicerat utkast. Misslyckas bearbetningen efter publicering mejlas ägaren i stället för att låten döljs. Sajten bygger inte om sig: spelaren hämtar `playlist.json` och texter direkt från media-bucketen vid varje sidladdning (`src/app.js`), så en ny eller ändrad låt syns direkt - länken till låten pekar redan på dess riktiga `/tracks/<slug>/`-URL, som fungerar genom sajtbucketens `error_document`-fallback innan nästa sajtbygge skapar den riktiga statiska sidan.

Alla 64 ursprungliga spår hanteras nu på samma sätt som varje spår skapat via admin: `admin/scripts/import-legacy-tracks.js` importerade dem en gång in i PostgreSQL-datamodellen från `scripts/legacy-playlist/` (den fil- och textkatalog som fanns innan admin, bevarad som importens källa), och `media-job` publicerade dem precis som vilket annat spår som helst. `scripts/legacy-covers/` och `scripts/upload-images.py` behövs fortfarande för att faktiskt lägga de redan beräknade bild-objekten i bucketen (ingen kodändring laddar upp filer åt dig), men det finns ingen separat publiceringsväg längre - allt går genom samma admin/media-job-pipeline.

Kvar att göra:

- Generativ AI-genererat omslag i stället för textplaceholdern, se [issue #1](https://github.com/anders-marten/the-energy-hour/issues/1).

### 2. Lyssnarsiffror

**Klart (november 2026):** lyssningar efter 30 sekunder och slutförda lyssningar räknas anonymt per spår och dag, och Info visar totalt och senaste 30 dagarna. Se [Lyssnarsiffror](#lyssnarsiffror) under Infrastruktur.

Kvar att göra:

- En statistikvy i adminläget, till exempel per dag och med slutförda lyssningar, som i dag bara finns i databasen.
- Övervakning av funktionen, till exempel en extern ping mot `/health`.

### 3. Multi-tenant (eventuellt)

**Mål:** Samma app ska kunna drivas för flera artister eller etiketter, var och en med egen domän, egna låtar och eget utseende.

- **Datamodell:** varje tenant får en egen spellista, egna texter, egna mediafiler under ett eget prefix eller i en egen bucket, och en egen konfiguration med namn, färger, logotyp, sociala länkar och manifest.
- **Routning:** tenant väljs efter domän eller underdomän. Förbyggda statiska sidor per tenant behåller dagens SEO-fördelar.
- **Isolering:** separata IAM-nycklar och prefix per tenant, så att en tenant inte kan skriva i en annans filer.
- **Bygge och deploy:** en byggmatris i GitHub Actions per tenant, eller ett bygge som körs när en tenant ändrar sitt innehåll.
- **Förutsättningar:** uppladdning (punkt 1) och lyssnarsiffror (punkt 2) bör finnas på plats först, eftersom de behöver vara tenant-medvetna från början. Dagens hårdkodade texter i `scripts/site-content.js` och färger i `src/styles.css` behöver flyttas till konfiguration.

## Kända brister och teknisk skuld

Det här är sådant som är värt att åtgärda, ungefär i prioritetsordning:

- **Ingen säkerhetskopia av ljudet, bilderna, spellistan eller texterna i molnet.** Versionshantering är avstängd på media-bucketen. Ett felaktigt `--delete` eller en felaktig uppladdning går inte att ångra. Aktivera versionshantering eller replikera till en andra plats.
- **Spellistan kontrolleras inte mot schemat.** Ett fel i `playlist.json` märks först på sajten. Lägg till validering i `npm run build`.
- **Inga automatiska tester av sajten.** Stats-funktionen har enhetstester och databastester, men gester och uppspelning har testats manuellt. Ett litet Playwright-test i WebKit och mobil storlek (spela, pausa, spola, öppna och stänga Discover, dra omslaget) skulle fånga många av de fel som hittades den här omgången.
- **CDK-stacken för CloudFront och DNS.** Den får inte driftsättas igen och inte tas bort (se nedan). Flytta posterna till OpenTofu eller ta bort CloudFront när det går.
- **Node 20 i GitHub Actions är föråldrat.** Actions varnar redan. Byt till Node 22 eller 24.
- **Lyssnarsiffrorna går att blåsa upp med flit.** Begränsningen per klient gäller per instans och bara i minnet, och vem som helst kan skicka händelser med rätt `Origin`. Det står lite på spel, men siffrorna ska läsas som ungefärliga.
- **Bilder.** Omslagen är cirka 7,5 MB totalt och serveras som JPEG/PNG i full storlek. AVIF/WebP i några storlekar (`srcset`) ger snabbare mobilladdning.
- **Säkerhetsrubriker** som Content-Security-Policy, `Referrer-Policy` och `Permissions-Policy` saknas och kan sättas i Edge Services.
- **Övervakning.** Det finns ingen upptidskontroll eller felrapportering från webbläsaren. En enkel extern ping mot sajten och mot en ljudfil räcker långt.
- **Dokumentationen.** Överlämningsdokumenten i rotkatalogen (`*_HANDOVER*.md`, `*_PLAN.md`, `*_INVESTIGATION.md`) är historik och kan flyttas till `docs/`.
- **Tillgänglighet** har förbättrats längs vägen men inte granskats systematiskt, till exempel kontrast, tangentbordsnavigering i Discover och `prefers-reduced-motion` i alla animationer.

## Drift och resurser

### AWS: CloudFront och DNS

CloudFront-distributionen `E27BVM56VP6GE4` och Route 53-posterna för `the-energy-hour.com` och `www` ägs av CloudFormation-stacken `the-energy-hour-main-stack` (CDK, `eu-west-1`).

- **Ta inte bort stacken.** Då försvinner CloudFront och DNS-posterna, och sajten går ner.
- **Driftsätt inte stacken igen.** Distributionens origin pekar nu på Scaleway, vilket har ändrats utanför CDK. En ny CDK-driftsättning kan återställa origin till den gamla S3-bucketen.
- **Stackens pipeline används inte.** `the-energy-hour-main-pipeline` och `the-energy-hour-pipeline-3` är avstängda sedan 2026-11-25. Driftsättningen görs av `.github/workflows/deploy.yml`.

`media.the-energy-hour.com` är en CNAME i Route 53-zonen `Z02620932D0CX2U386KT4` som pekar på Edge Services-pipelinen för media. `stats.the-energy-hour.com` är en CNAME i samma zon som pekar på stats-funktionen (`theenergyhourstatsipb3sl7j-stats.functions.fnc.fr-par.scw.cloud`). Båda posterna har lagts in för hand och ingår inte i någon stack.

### Scaleway

- Projekt: `ungap-the-energy-hour` (`2b51727e-5099-4e8e-ba86-70dab30a8261`)
- Region: `fr-par`
- Sajtens bucket: `ungap-the-energy-hour-prod` (privat, serveras via Edge Services)
- Sajtens Edge-pipeline: `af3a7f64-0728-49da-8637-65941dc6d3a1` (`af3a7f64-0728-49da-8637-65941dc6d3a1.svc.edge.scw.cloud`)
- Media-bucket: `the-energy-hour-media`
- Media-pipeline: `508dd936-f76d-4c04-8b4a-c249cf22620b`
- Stats-funktion: namespace `the-energy-hour-stats`, funktion `stats` (`432f062e-f231-4fef-be80-ee64119b7fb8`, även i workflowet), domän `stats.the-energy-hour.com`
- Stats-databas: `energy_hour` på den delade instansen `ungap-live-db` (`fr-par/56a5d49a-7901-44ec-ba11-8eb9c798846f`, PostgreSQL 16, Live-projektet), med användarna `energy_hour_owner` och `energy_hour_app`. Lösenorden finns bara i OpenTofu-staten och i funktionens hemliga miljövariabler.
- OpenTofu-state: `s3://ungap-live-tofu-state/the-energy-hour/terraform.tfstate`

### GitHub Secrets

- `SCW_DEPLOY_ACCESS_KEY`, `SCW_DEPLOY_SECRET_KEY`: deployerns nyckel. Den får skriva till objekt i projektet, tömma Edge-cachen och driftsätta funktioner i projektet (`FunctionsFullAccess`), men media-bucketens policy släpper inte in den.
- `SCW_BUCKET_NAME`, `SCW_PROJECT_ID`, `SCW_EDGE_PIPELINE_ID`
- `AWS_INVALIDATION_ROLE_ARN`, `CLOUDFRONT_DISTRIBUTION_ID`: CloudFront-invalidering via OIDC

Miljön `production` (bara `main`) har:

- `STATS_OWNER_DATABASE_URL`: `energy_hour_owner` för migreringar. Rollen har bara rättigheter i databasen `energy_hour`.
- `STATS_DATABASE_CA`: CA-certifikatet för `ungap-live-db`.
- `ARTIST_PROFILE_DATABASE_URL`: `energy_hour_artist_build_reader`, som byggen och policykontrollen använder för att läsa aktiverade artister. Rollen har bara `SELECT` på `energy_hour.artist` (`admin/migrations/019_build_reader_grants.sql`). OpenTofu (`deploy/infra/build-reader.tf`) äger användaren men inte lösenordet, som bara finns i hemligheten.

Båda sattes direkt från OpenTofu-staten med `python3 deploy/tofu.py output -raw <namn> | gh secret set <NAMN> --env production`. Gör om det om ägarens lösenord eller certifikatet byts.

Hemligheter ska aldrig committas.

### OpenTofu lokalt

Lokal konfiguration ligger i den ignorerade filen `config/the-energy-hour-deploy.local.json`.

```sh
python3 deploy/tofu.py init
python3 deploy/tofu.py plan \
  -var-file=../../config/the-energy-hour-deploy.local.json \
  -out=deployment.tfplan
python3 deploy/tofu.py apply deployment.tfplan
```

Planer och statefiler får inte committas.

### Första superadmin i produktion

Förbered kontot medan den gamla adminversionen fortfarande är aktiv. Installera adminpaketets beroenden med `npm --prefix admin ci`. Sätt `ADMIN_OWNER_DATABASE_URL` via den befintliga säkra ägaranslutningen och `PGSSLROOTCERT` till produktionsdatabasens CA-fil. Sätt `ADMIN_SUPERADMIN_EMAIL` till den avsedda e-postadressen i skalet och som GitHub Actions-variabel i miljön `production`.

```sh
admin/scripts/migrate.sh
node admin/scripts/bootstrap-superadmin.js
node admin/scripts/bootstrap-superadmin.js --check
```

Skriptet läser en ny lösenfras två gånger utan eko i terminalen och sparar en saltad scrypt-hash. Vid omkörning verifieras den befintliga rollen och hashen, och kontot lämnas orört. CI kör kontrollen efter migrationerna och före uppladdning av den nya adminfunktionen. Verifiera inloggningen med lösenfras och e-postkod efter release.

### Repository

- Namn: `the-energy-hour`, ägare `Anders Mårtén (anders-marten)`, repository-id `1212362677`
- Licens: se `LICENSE`
