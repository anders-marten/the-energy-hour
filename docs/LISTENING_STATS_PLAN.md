# Lyssnarsiffror

## Mål

Samla anonym lyssnarstatistik för The Energy Hour och visa den i varje låts
Discover/Info-flik:

- Totalt antal lyssningar
- Antal lyssningar under de senaste 30 dagarna

En lyssning räknas när en låt har spelats i minst 30 sekunder. Slutförd
uppspelning räknas också separat.

## Arkitektur

```text
The Energy Hour
  -> Scaleway Serverless Function
  -> PostgreSQL energy_hour-schema
  -> appens Discover/Info-flik
```

Live-server-v3 ändras inte. Serverless-funktionen blir en separat deploybar
enhet under The Energy Hour-projektet. Den använder en avgränsad PostgreSQL-roll
som endast har åtkomst till `energy_hour`-schemat.

## Datamodell

Använd daglig aggregering i stället för att lagra råa lyssningshändelser.

```sql
CREATE SCHEMA IF NOT EXISTS energy_hour;

CREATE TABLE energy_hour.listening_daily (
    track_id text NOT NULL,
    day date NOT NULL,
    listens integer NOT NULL DEFAULT 0,
    listened_seconds bigint NOT NULL DEFAULT 0,
    completed integer NOT NULL DEFAULT 0,
    PRIMARY KEY (track_id, day),
    CONSTRAINT listening_daily_listens_nonnegative
        CHECK (listens >= 0),
    CONSTRAINT listening_daily_seconds_nonnegative
        CHECK (listened_seconds >= 0),
    CONSTRAINT listening_daily_completed_nonnegative
        CHECK (completed >= 0)
);
```

Frontendlagrade ID:n eller andra personliga identifierare sparas inte i
databasen. IP-adresser lagras inte av applikationen.

## API-kontrakt

### Registrera lyssningshändelse

```http
POST /listening-event
Content-Type: application/json
```

```json
{
  "trackId": "track-id",
  "event": "listened-30-seconds"
}
```

Tillåtna händelser är:

- `listened-30-seconds`
- `completed`

Serverless-funktionen ska:

- Validera JSON och begränsa requeststorleken
- Kontrollera att låt-ID finns i spellistan
- Begränsa CORS till `the-energy-hour.com`
- Begränsa antal händelser per session eller IP
- Utföra en atomisk UPSERT i PostgreSQL
- Returnera `204 No Content`

### Hämta låtstatistik

```http
GET /track-stats?trackId=<id>
```

Svar:

```json
{
  "trackId": "track-id",
  "total": 1234,
  "last30Days": 87
}
```

Svaren ska cachelagras i cirka 5–15 minuter. Totalt och 30-dagarsvärdet ska
beräknas med datumbaserade gränser, inte med en flygande varaktighet som beror
på serverns exakta klockslag.

## Säkerhet och integritet

- Använd en separat PostgreSQL-roll för Serverless-funktionen.
- Rollen får bara INSERT, UPDATE och SELECT i `energy_hour`-schemat.
- Databaslösen lagras som Scaleway secret, aldrig i Git eller frontend.
- Använd TLS mot PostgreSQL.
- Begränsa publika nätverks- och databastillgångar så långt som den befintliga
  infrastrukturen tillåter.
- Hämta statistik utan personidentifierare.
- Använd medvetet tydlig integritetstext om frontend eller adminverktyg ändras
  så att detaljer lagras senare.

## Spelarintegration

I `src/app.js`:

- Starta en ny lyssningssession per låt som börjar spelas.
- Skicka `listened-30-seconds` när uppspelningen faktiskt når 30 sekunder.
- Skicka `completed` vid `ended`.
- Deduplikera båda händelserna inom låtens session.
- Återställ räknaren när låten byts.
- Räkna inte pausad eller spolkorrigerad tid som kontinuerlig uppspelning.
- Skicka händelserna med `keepalive` eller motsvarande så en
  flikstängning inte avbryter dem.

Händelserna får endast innehålla låt-ID och händelsetyp. Inga användar-ID,
cookies eller IP-adresser ska läggas till i requesten.

## Appvisning

Lägg till en kompakt statistikrad i låtens Discover/Info-flik:

```text
1 234 totalt · 87 senaste 30 dagarna
```

Beteende:

- Statistik hämtas när låten öppnas eller väljs.
- Korta cachelagras i session eller minne.
- Vid laddning visas en neutral platsmarkering.
- Vid fel visas inget störande felmeddelande till användaren.
- Siffrorna uppdateras inte sekundvis i realtid.
- Cachelagrade svar räcker för publik visning.

Siffrorna ska fungera i både mobilens löpande fliklayout och i desktopfliken,
utan att ändra befintlig Discover/Info-logik.

## Deploy

Lägg till i The Energy Hour CI/CD:

- Bygg och testa Serverless-funktionen.
- Publicera en versionsmärkt deployment.
- Skapa eller migrera `energy_hour`-schemat.
- Konfigurera separat endpoint och databas secret.
- Lås Scaleway CLI-versionen i GitHub Actions.
- Lägg till smoke-test mot både händelse- och statistikendpoint.
- Töm inte cache eller CDN i onödan vid backend-konfigurationsändringar.

## Tester

Minimikriterier:

- 30 sekunder räknas endast en gång per låt och session.
- Fullföljd lyssning räknas endast en gång per låt och session.
- Byte av låt återställer lyssningsräknaren.
- Paus och spolning ger inte felaktiga lyssningar.
- Ogiltiga låt-ID:n avvisas.
- CORS fungerar från produktionen.
- CORS avvisar andra ursprung.
- Rate limiting och ogiltiga payloads hanteras säkert.
- PostgreSQL UPSERT är atomisk.
- Statistikeendpointen returnerar rätt total och 30-dagarsvärde.
- Appen fungerar fortsättningsvis på iPhone.
- En misslyckad statistikförfrågan stör inte uppspelningen.

## Leveransordning

1. Databasschema och begränsad PostgreSQL-roll
2. Serverless-endpoint för att ta emot händelser
3. Serverless-endpoint för att läsa låtstatistik
4. Lyssningshändelser i spelaren
5. Statistikvisning i Discover/Info
6. Cache, övervakning och smoke-test
7. Gradvis drift med felkontroll

## Uppskattning

- Fas 1–3: 2 arbetsdagar
- Fas 4–5: 1–2 arbetsdagar
- Fas 6–7: 1 dag

Sammanlagt: cirka 3–5 arbetsdagar för en komplett MVP.
