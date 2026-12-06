# Plan för uppladdning och metadata

## Mål

Skapa ett skyddat adminflöde där en låt kan laddas upp tillsammans med:

- Titel och låt-ID
- Teaser, story och lyrics
- Credits
- Releasefält
- Länkar till streaming- och övriga tjänster
- Omslag och tumnagel
- Ljudfil

Målet är att hela flödet ska kunna göras i webbgränssnittet. Git, terminal,
lokala Scaleway-credentials och manuella scripts ska inte behövas vid en
normal uppladdning.

## Rekommenderad arkitektur

```text
Skyddat admingränssnitt
  -> autentiserad API
  -> Scaleway Transactional Email för MFA
  -> PostgreSQL energy_hour-schema
  -> presignerad uppladdning direkt till Object Storage
  -> Scaleway Serverless Job för ljud- och bildbehandling
  -> public snapshot och GitHub Actions-bygg
  -> statisk webb-bucket och CDN
```

Live-server-v3 förändras inte. Admin, webhookar och Worker ska ligga i separata
The Energy Hour-komponenter eller i separata tjänster.

## Återanvändning från ungap Photo

Photo-booth innehåller flera beprövade mönster som ska återanvändas för
The Energy Hour:

- **Separat lagringsprojekt och IAM-identitet:** appens nyckel får inte tillgång
  till Live eller övriga gemensamma Scaleway-resurser.
- **Explicit databas migration:** produktion migreras separat före den nya
  appimagen. Startup stänger av start om migrationsschemat saknas.
- **Uppladdning som beständig reservation:** ett stabilt upload-ID reserverar en
  låt och stoppet kan återupptas.
- **Statusmaskin:** låtens status går från `draft` till `uploaded`,
  `processing`, `ready`, `published` eller `failed`.
- **Publicering i databastransaktion:** objekt och metadata markeras färdiga
  tillsammans ur konsumenternas perspektiv.
- **Advisory locks:** PostgreSQL-advisory locks serialiserar konkurrerande
  publiceringar och bearbetning för samma låt.
- **Automatisk återhämtning:** ofullständiga uppladdningar och processresultat
  söks upp vid start och periodiskt, utan att en pågående låt berörs.
- **Idempotency-key:** samma UUID kan skickas på nytt efter timeout och får inte
  skapa två låtar eller två publiceringar.
- **Separat privat bucket och CDN-publicering:** original och arbetsobjekt hålls
  privata; endast bearbetade mediaobjekt publiceras till media-bucketen.
- **Lifecycle regler:** ofullständiga multipart-uppladdningar stoppas efter en dag
  och temporära exports/arbetsobjekt får begränsad retention.
- **Verifierad local/production-isolering:** lokala RustFS- eller Compose-miljöer
  använder fake credentials och separat databas. Cloud credentials används inte
  i lokala tester.
- **Image och state separerade:** OpenTofu använder låst provider-version,
  separat state-nyckel, fullständig commit-SHA och prevent_destroy på kritiska
  resurser.
- **Hemligheter som miljövariabler:** API-nycklar och databaskoder sätts som
  Scaleway secret environment variables, inte i normal databasjson eller Git.

Det finns två relevanta skillnader från photo-booth:

1. Photo-booth skickar bilden i HTTP-anropet till servern. För låtar och flera
   stora filer är det bättre att låta browsern göra presigned `PUT` direkt till
   en privat upload-bucket.
2. Photo-booth presignerar nedladdningar av färdig ZIP-export. Samma
   AWS SDK-mönster kan användas för tidsbegränsade nedladdningar, men inte för
   att skapa permanenta publika medie-länkar.

## Datamodell

PostgreSQL är source of truth. `public/playlist.json` blir fortsättningsvis en
publikerad byggfil och ska inte vara det primära redigeringsgränssnittet.

```sql
CREATE SCHEMA IF NOT EXISTS energy_hour;

CREATE TABLE energy_hour.track (
    id text PRIMARY KEY,
    title text NOT NULL,
    slug text NOT NULL UNIQUE,
    teaser text,
    story text,
    lyrics text,
    credits text,
    duration_seconds numeric,
    cover_object_key text,
    thumbnail_object_key text,
    audio_object_key text,
    status text NOT NULL,
    featured boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    published_at timestamptz,
    CONSTRAINT track_status_valid
        CHECK (status IN (
            'draft',
            'uploaded',
            'processing',
            'ready',
            'published',
            'failed'
        ))
);

CREATE TABLE energy_hour.track_release (
    track_id text PRIMARY KEY REFERENCES energy_hour.track(id) ON DELETE CASCADE,
    release_type text,
    release_date text,
    label text,
    isrc text,
    barcode text
);

CREATE TABLE energy_hour.track_link (
    track_id text NOT NULL REFERENCES energy_hour.track(id) ON DELETE CASCADE,
    platform text NOT NULL,
    url text NOT NULL,
    PRIMARY KEY (track_id, platform)
);

CREATE TABLE energy_hour.track_upload (
    id uuid PRIMARY KEY,
    track_id text NOT NULL REFERENCES energy_hour.track(id) ON DELETE CASCADE,
    kind text NOT NULL,
    object_key text NOT NULL,
    original_name text,
    content_type text,
    byte_size bigint,
    sha256 text,
    state text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
```

Lägg till en migrationshantering och index för status, publiceringsdatum och
spår-ID.

## MFA med Scaleway Transactional Email

### Beslut

Använd Scaleway Transactional Email för andra faktorn i ett e-postbaserat
tvåstegsflöde. Endast administratörens registrerade adress kan logga in.

```text
Ange e-post
  -> verifiera lösenord/passphrase
  -> skicka 6-siffrig engångskod via Scaleway TEM
  -> verifiera kod och enhet
  -> skapa kortlivad HTTP-only session
```

Anledningen till att inte använda en ren magic link som enda autentisering är
att den då ofta är samma faktiska kontroll som MFA-meddelandet.
Lösenord eller godtycklig passphrase plus e-postkod ger två tydliga faktorer.

### Datamodell för login

```sql
CREATE TABLE energy_hour.admin_account (
    id uuid PRIMARY KEY,
    email text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_login_at timestamptz
);

CREATE TABLE energy_hour.admin_login_challenge (
    id uuid PRIMARY KEY,
    account_id uuid NOT NULL REFERENCES energy_hour.admin_account(id),
    code_hash text NOT NULL,
    expires_at timestamptz NOT NULL,
    attempts integer NOT NULL DEFAULT 0,
    consumed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
```

Lagra inte MFA-koden i klartext. Spara endast en tidsbegränsad hash.

### MFA-regler

- Koden är sex siffror och giltig i högst 10 minuter.
- Maximalt fem felaktiga försök per utmaning.
- Högst fem utmaningar per adress och timme.
- En utmaning kan endast användas en gång.
- Använd kryptografiskt säker slumpgenerering.
- Lösenord hashas med Argon2id.
- Sessioner är kortlivade och lagras i HTTP-only, Secure, SameSite cookies.
- All krävande administration kräver en aktiv MFA-session.
- Användnyttiga åtgärder loggas i en separat auditlogg.

### Scaleway TEM-integration

Återanvänd befintlig integration från live-server-v3 där den är robust:

- REST-endpoint i `fr-par`
- `X-Auth-Token`
- Projekt-ID
- Verifierad från-adress
- HTML och textversion
- Avsändarnamn
- Högst 15 sekunder HTTP timeout
- Ingen loggning av kod eller full HTML

Hämta detaljerna från den befintliga `ScalewayEmailSender`-implementeringen,
men kopiera dem inte till browsern eller en GitHub Actions secret som frontend
kan läsa.

Nycklar:

- `SCW_TEMP_EMAIL_API_SECRET`
- `SCW_TEMP_EMAIL_PROJECT_ID`
- `TEMP_EMAIL_FROM_ADDRESS`

Frågan om e-postleverantörens API-nyckel och produktionens secrets ska vara en
del av e-postens miljökonfiguration och inte av spellistan eller webbsitekoden.

### Recovery

Första versionen ska inte ha självbeträffande lösenordsåterställning.

- Lösenordsändring görs av befintlig administratör.
- Förlorad e-poståtkomst blockerar inloggning tills administratörens behörighet
  återställs på ett säkert sätt.
- Vid felaktiga retry-försök ska samma generiska svar visas för alla adresser.
- Svar får inte avslöja om en adress är registrerad.

## Uploadflödet

### 1. Skapa draft

En MFA-autentiserad användare skickar metadata:

```json
{
  "title": "Låttitel",
  "slug": "lattitel",
  "teaser": "Kort beskrivning",
  "story": "Lång berättelse",
  "lyrics": "text",
  "credits": "Författarkredit",
  "release": {
    "type": "Single",
    "date": "2026-11-26",
    "label": "The Energy Hour",
    "isrc": "",
    "barcode": ""
  },
  "links": {}
}
```

API:t:

- Validerar fälten mot `playlist.schema.json`
- Skapar låt-ID
- Kontrollerar att slug är unik
- Skapar låten i status `draft`
- Skriver ändringen i auditloggen

### 2. Begär uppladdning

API:t returnerar en tidsbegränsad presignerad URL för:

- Originalaudio
- Omslag
- Tumnagel
- Lyrics som textfil

Regler:

- Max ljudstorlek: fastställa innan implementation
- Tillåtna ljudformat: WAV, AIFF, MP3, AAC/M4A
- Tillåtna bildformat: JPEG och PNG; senare WebP/AVIF
- Text: UTF-8
- Presignat URL gäller högst 15 minuter
- URL:n är bunden till låt-ID, filtyp och bytegräns
- Browsern får aldrig Scaleway API-secret eller databassettings

### 3. Server-side validering

Efter uppladdningen begärs en explicit `process`-handling.

Servern eller Serverless Job kontrollerar:

- Objektets existens
- Content type
- Bytegräns
- SHA-256
- `ffprobe`
- Ljudlängd
- Bilddimensioner
- UTF-8-lyrik
- Video eller annan kodning avvisas

Om en fil inte validerar ändras låtens status till `failed` och en tydlig
användarvänlig åtgärd visas i admin.

### 4. Ljudoch bildbearbetning

En Scaleway Serverless Job tar över:

- Alla format (WAV/AIFF, AAC/M4A, MP3) kodas till AAC-LC 256 kbps i M4A
- Ljudstyrkan normaliseras (media-job/src/loudness.js): `ebur128` mäter
  integrerad ljudstyrka och true peak, sedan läggs en fast gain på hela låten
  med `volume`, `gainDb = min(-14 - LUFS, -1 - dBTP + 2)`. Lätt mastering
  (på som standard, kan stängas av per uppladdning i admin,
  `track_upload.limiter`) låter gainen lyfta topparna upp till 2 dB över
  taket, och en true peak-limiter (`alimiter` på 4x översamplat ljud,
  tröskel -1,2 dBTP) tar ned just de topparna. Utan lätt mastering är
  tillägget 0 och ingen limiter körs. Topptaket går före loudnessmålet, så en
  dynamisk låt kan hamna under -14 LUFS. Den kodade filens true peak
  kontrollmäts; ligger den över taket kodas originalet om med lägre
  limitertröskel, eller lägre gain utan limiter (högst tre försök). Ingen EQ
  eller kompression.
- AAC-kodaren är Fraunhofers libfdk_aac (egen ffmpeg-build i
  media-job/Dockerfile): ffmpegs inbyggda kodare lade till oförutsägbara
  toppar på 2-4 dB
- Mätvärden, gain och tid per pass sparas i `track_upload.audio_processing`
- Originaluppladdningen ändras aldrig
- `moov` atom placerad först
- Metadata rensas
- Längden kontrolleras mot originalet
- Jobretur skriver objekt med innehållshash i filnamnet
- Om samma audio/metadata hashas igen skrivs inte dubbla objekt
- Omslag genereras i definierade storlekar

Det befintliga scriptsystemet kan återanvändas som kodbibliotek i Joben, men
macOS-specifika verktyg som `afconvert` måste ersättas med en Linux-kompatibel
ffmpeg eller motsvarande mjukvara.

### 5. Förhandsgranskning

Status blir `ready` när:

- Ljud har bearbetats
- Objekt är offentligt tillgängliga via Edge Services
- Metadata är komplett och giltigt
- Låten har minst omslag eller en godkänd fallback
- Lyric är giltig om den anges

**Implementerat (november 2026):** `media-job` genererar ett enkelt
textplaceholder-omslag (titel på en mörkblå gradient) om inget laddats upp,
så en låt alltid har ett omslag eller en godkänd fallback. Se
[issue #1](https://github.com/anders-marten/the-energy-hour/issues/1) för
att ersätta detta med ett genererat omslag.

Publiceringen sker automatiskt när en låt blir `ready` (se Publicering
nedan) - det finns ingen separat, explicit “Publish”-handling att invänta.
Admin gränssnittets förhandsvisning är därför en vy av det som redan är på
väg att publiceras (eller just publicerats), inte en gate för att komma
dit.

### 6. Publicering

**Beslut (november 2026):** sajten byggs *inte* om vid publicering. Den är
dynamisk: spelaren hämtar `playlist.json` och texter direkt från
media-bucketen vid varje sidladdning (`src/app.js`), inte från sajtens eget
bygge. Att publicera är därför bara att skriva den uppdaterade
`playlist.json` (och eventuella texter) till media-bucketen - det är `media
-job`s sista steg när en låt blir klar (`publishReadyTracks` i
`media-job/src/handler.js`), ingen separat admin-åtgärd eller
GitHub Actions-körning behövs. De SEO-genererade statiska sidorna
(`index.html`, `dist/tracks/<slug>/`) uppdateras fortfarande bara vid nästa
vanliga sajtbygge/driftsättning.

Publikationen ska vara körbar om och om igen: om publiceringen misslyckas av
tillfälliga skäl (till exempel ett nätverksfel) markeras inte låten som
publicerad - den stannar i `ready` och plockas upp igen av nästa körning.
Misslyckas valideringen mot `playlist.schema.json` i stället markeras låten
`failed` med en `failure_reason` (ett datafel löser sig inte av sig själv),
och den tidigare publicerade posten i `playlist.json` (om någon) lämnas
orörd.

**Implementerat (november 2026):** alla 64 ursprungliga spår är nu
PostgreSQL-rader precis som varje spår skapat via admin -
`admin/scripts/import-legacy-tracks.js` importerade dem en gång från
`scripts/legacy-playlist/` (som finns kvar som den importens källa, inte
som en separat publiceringsväg) med status `ready` och deras redan kända
objektnycklar. `media-job`s vanliga publiceringspass plockade sedan upp
dem och publicerade dem på exakt samma sätt som alla andra spår.

**Implementerat (december 2026):** admin-flödet skrevs om kring hur en
vanlig användare faktiskt arbetar, inte den tekniska modellen:

- En låt skapas med bara ett server-genererat `id` (UUID) så fort
  ljudfilen väljs eller släpps - innan någon titel finns. Titel (och
  därmed slug) sätts separat via `PATCH /api/tracks/:id`, som också
  används för alla senare redigeringar (`admin/src/service.js`s
  `validateTrackUpdate`).
- **"Publicera" gör låten synlig direkt, innan ljudet är färdigbearbetat.**
  En ny `submitted_at`-kolumn är den explicita spärren mellan "redigeras i
  admin" och "media-job får bearbeta/publicera den" - `status='uploaded'`
  (validerat ljud) räcker alltså inte längre ensamt. `POST
  /api/tracks/:id/submit` skriver omedelbart en minimal post (titel, slug,
  teaser, story, credits, lyrics - inget ljud/omslag/tumnagel) till
  `playlist.json` i media-bucketen; `media-job` skriver senare över samma
  post med den fullständiga, bearbetade versionen. Appen visar redan
  "bearbetning pågår" istället för spelarkontroller när `audio`-fältet
  saknas (`src/app.js`s `usesAudio()`).
- Eftersom `playlist.json` nu har två oberoende skrivare (admin och
  `media-job`) delar de ett globalt Postgres-advisory-lock
  (`PLAYLIST_LOCK_KEY`, samma konstant i båda filerna) runt läs-ändra-skriv
  av objektet - den tidigare saknade låsningen är alltså löst.
- Länken "Publicera" visar pekar på den riktiga `/tracks/<slug>/`-URL:en,
  inte en tillfällig query-parameter: sajtens bucket har redan
  `error_document`-fallback till `index.html` för en ännu inte byggd sida
  (`deploy/infra/storage.tf`), och `src/app.js` matchar nu även
  `location.pathname` mot varje spårs `slug`-fält i `playlist.json` (nytt
  fält) när ingen `<meta name="teh-track">` finns. Länken fungerar alltså
  direkt, och självläker när nästa vanliga sajtbygge skriver den riktiga
  statiska sidan.
- Tumnageln är inte längre en egen uppladdning: den härleds alltid från
  samma omslagsbild (uppladdad eller fallback) av `media-job`, bara
  nedskalad till sin egen målbredd (`IMAGE_TARGET_WIDTH.thumbnail`).
- Lyrics-textfilsknappen läser filen direkt i webbläsaren
  (`file.text()`) och fyller textfältet - ingen serveruppladdning. Den
  gamla `kind=lyrics`-uppladdningsvägen (som aldrig användes - innehållet
  nådde aldrig `track.lyrics`) togs bort.
- Om bearbetningen misslyckas efter att låten redan är synlig i
  "bearbetning pågår"-läge, mejlar `media-job` ägaren
  (`sendFailureEmail` i `media-job/src/handler.js`) istället för att dölja
  eller ta bort låten - den stannar synlig tills ägaren åtgärdar och laddar
  upp på nytt.
- `media_job_schedule` kortades från var 10:e till varannan minut
  (`deploy/infra/media-job.tf`), eftersom synligheten redan sker direkt via
  "Publicera" - cronen avgör nu bara hur snabbt en låt blir spelbar, inte
  om länken fungerar.

## Säkerhet

- HTTP-only MFA-session och CSRF-skydd
- Samma CORS-regler för admin och API
- Separata IAM-policyer för upload, process och deploy
- Presignerade URL:er med kort livstid
- Private uploads och verifierade public-objekt
- Ingen public `PUT`-åtkomst
- Inga objektarkiv som innehåller originalfilens interna metadata
- Versionshantering för media-bucket
- Auditlogg för login, upload, process, publish och radering
- Alarmera vid upprepade MFA-fel

## Infrastruktur som kod

Utöka `deploy/infra/` med:

- Separat privat upload-bucket
- IAM application för admin/API
- IAM policy för presigned upload
- IAM policy för media-job
- Serverless Function eller Serverless Job
- TEM- och PostgreSQL-secrets
- Cache/TLS-konfiguration för media
- Bucket lifecycle och eventuell media-versionering

Behåll befintlig public media-bucket för publicerade filer. Lägg inte in
publika uppladdningar i den befintliga bucketen.

## Testning

### MFA

- Fel lösenord avslöjas inte
- Fel e-post avslöjas inte
- Sexsiffrig kod verifieras exakt en gång
- Förfallna koder avvisas
- Åtgärd vid fem felaktiga försök
- Rate limiting fungerar
- Session cookies är HTTP-only, Secure och SameSite
- Logout ogiltigförklarar session
- TEM-fel loggas utan att koden exponeras

### Uppladdning

- Ogiltig filtyp avvisas
- För stor fil avvisas
- Filnamn och sökvägar normaliseras
- Presigned URL kan inte användas för annan bucket eller nyckel
- SHA-256 kontrolleras
- Ändringar i metadata valideras innan publicering
- Jobbrerun är idempotent

### Publicering

- Ogiltig låt kan inte publiceras
- `dist` innehåller rätt låt, metadata och canonical URL
- Gamla publicerade låtar tas inte bort på grund av delvis bygge
- CDN-cache och tidigare låtreferenser fungerar som förväntat
- Publicerad låt kan återpubliceras och rullas tillbaka via objektversioner

### Adminbibliotek, redigering och borttagning

- Adminvyn listar alla låtar och låter administratören välja en låt till redigeringsläget.
- Publicerade låtar kan redigeras via befintliga metadatafält. Titel och slug är
  låsta efter första publicering eftersom de är en del av permanenta länkar.
- Textändringar på publicerade låtar uppdaterar både lyrics-objektet och
  `playlist.json` direkt.
- Borttagning är en hard delete: databasraden, länkar, releaseinformation,
  originaluploads, bearbetad media, lyrics och publik låtdata tas bort.
- UI:t kräver två bekräftelser och att låtens titel skrivs exakt innan en
  borttagning körs.
- Objektstädning rapporterar partiella fel utan att låtsas att alla externa
  objekt raderades korrekt.

## Leveransordning

1. Datamodell, migrationsplan och auditlogg
2. Admin MFA med Scaleway Transactional Email
3. Skyddad adminruta för låtdraft och metadata
4. Presignerade uppladdningar
5. Server-side validering
6. Serverless ljud- och bildbearbetning
7. Förhandsgranskning
8. Publikation och statiskt bygge
9. Återställning, testning och produktionsdrift

## Uppskattning

- Datamodell och infrastrukturer: 2–3 dagar
- MFA och adminautentisering: 2–3 dagar
- Metadata och presignerade uppladdningar: 3–5 dagar
- Ljud- och bildbearbetning: 3–5 dagar
- Förhandsvisning och publicering: 3–5 dagar

Hela MVP:n är rimligen 10–20 arbetsdagar, beroende på om befintligt
live-server-v3-UI eller en ny separat adminapp återanvänds.
