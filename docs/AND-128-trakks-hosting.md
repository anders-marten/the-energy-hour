# AND-128 · Hosting och CDN för trakks.org

Förslag, 2026-11-29. [AND-128](https://linear.app/ungap-ab/issue/AND-128/utred-hosting-och-cdn-for-trakksorg)

## Utfall, 2026-12-15

Det blev Bunny i stället för Scaleway Edge Services. Edge Services gav inget hanterat certifikat för `trakks.org` i provet den 30 november. Scaleway har kvar DNS och den gemensamma bucketen med ett prefix per artist. Rekommendationen nedan är kvar som underlag.

| Del | Lösning i drift |
|---|---|
| `trakks.org` | `ALIAS` till Bunny pull zone 7108041, certifikat från Bunny. Regler i `deploy/bunny/`. |
| `media.trakks.org` | Bunny pull zone `trakks-media`, samma mediabucket som tidigare. |
| `admin.trakks.org` | `CNAME` till admin-funktionen på Scaleway. `admin.the-energy-hour.com` ligger kvar som alias. |
| Artister | En sökväg per artist, `trakks.org/<artist>/`. Inga subdomäner och inget wildcard-certifikat. |
| `the-energy-hour.com` | Oförändrat: CloudFront framför Scaleway. |

## Rekommendation

Behåll Scaleway som registrar och DNS-leverantör. Använd en gemensam Scaleway Object Storage-bucket i website-läge och en Edge Services-pipeline för `trakks.org`. Publicera varje bygge under sitt artistprefix, exempelvis `hjalmar/` och `funkma/`. Använd en apex-`ALIAS` i Scaleway DNS om den valda Edge-endpointen kräver det och låt Edge Services hantera Let's Encrypt-certifikatet för `trakks.org`. Alla artistsökvägar delar certifikatet. Behåll The Energy Hours befintliga domän och distribution. [Scaleway om DNS-poster](https://www.scaleway.com/en/docs/domains-and-dns/reference-content/understanding-dns-records/) · [Edge Services-pipeline](https://www.scaleway.com/en/docs/edge-services/how-to/create-pipeline/)

Behåll `media.the-energy-hour.com` som mediaorigin för piloten. Verifiera ljud, Range-anrop och de webbläsaranrop som behöver CORS från `https://trakks.org`. Alla artistvägar delar detta origin i webbläsaren. Behåll befintlig admindomän under piloten och hantera `admin.trakks.org` som ett separat beslut. Inför artistavgränsad stats innan den slås på för Trakks.

## Routing och cache

| URL | Hantering |
|---|---|
| `/` | En separat Trakks-startfil på bucketens rot. |
| `/hjalmar` | Permanent omdirigering till `/hjalmar/` med querystring bevarad. Samma regel gäller låtsidor utan slutsnedstreck. |
| `/hjalmar/` | Website-origin serverar `/hjalmar/index.html`. |
| `/hjalmar/tracks/en-lat/` | Website-origin serverar `/hjalmar/tracks/en-lat/index.html`. |
| `/hjalmar/assets/app.hash.js`, `/hjalmar/playlist.json` | Läs filen från samma sökväg. |
| Saknad artist, låt eller fil | Returnera HTTP 404. Konfigurera ett separat feldokument och verifiera HTTP-status i AND-134. |

Verifiera HTTP till HTTPS, slutsnedstreck och att appens `?track=` bevaras vid omdirigering. [Scaleway om bucket website](https://www.scaleway.com/en/docs/object-storage/how-to/use-bucket-website/)

Ladda upp hashade assets först med lång TTL och `immutable`. Ge HTML, spellista och andra stabila URL:er kort TTL. Synka bara målartistens prefix och töm ändrade och borttagna URL:er via Edge Services API med en lista av exakta sökvägar. Ta med publika katalog-URL:er och eventuella direktlänkade `index.html`-varianter. Registrera fingeravtrycket efter uppladdning och verifierad cachetömning. Scaleway dokumenterar tömning per objekt eller för hela pipelinen. Planera därför för en URL-lista per artist. [Scaleways cacheguide](https://www.scaleway.com/en/docs/edge-services/how-to/configure-cache/)

## Kostnad per månad

Exempel för pilot med två artister, 1 GB statiska objekt, 20 GB leverans, 100 000 HTTPS-anrop och 20 artistpubliceringar per månad. Beloppen är före skatt och gäller sajterna. Befintlig media, domänförnyelse och GitHub Actions ingår inte.

| Alternativ | Uppskattning |
|---|---|
| CloudFront pay-as-you-go och privat S3 | Cirka **0–0,50 USD/mån** om AWS-kontot har utrymme kvar i CloudFronts fria nivå. Scaleway DNS ligger kvar. S3-lagring och anrop bedöms till några cent upp till cirka 0,50 USD, och det integrerade ACM-certifikatet är kostnadsfritt. |
| CloudFront fast pris | **0 USD/mån** för Free med 1 miljon anrop och 100 GB som månadsnivåer, eller **15 USD/mån** för Pro. Planerna kan inkludera S3-lagringskrediter. Bekräfta plantillgänglighet och hur den hanteras i OpenTofu innan eventuell aktivering. |
| Scaleway Edge Services och Object Storage | Starter kostar **0,99 EUR/mån** med en pipeline och 100 GB cachetrafik. Om den inkluderade pipelinen redan används blir en ytterligare pipeline **4 EUR/mån**, plus lagring och eventuellt trafikpåslag enligt befintlig plan. En gemensam bucket kräver bara en pipeline för Trakks. |

Scaleway-priset beror på projektets plan och antalet lediga pipelines. En gemensam bucket och pipeline ger samma grundkostnad när fler artistprefix tillkommer. [Scaleway-priser](https://www.scaleway.com/en/pricing/network/)

## Verifiering i separat Scaleway-testmiljö

Den 29 november 2026 kördes provet i ett tillfälligt projekt med Starter, en bucket i website-läge, en pipeline och Scaleways standarddomän. Testobjekten var syntetiska HTML-filer med publik läsrätt på objektnivå. HTTPS svarade med rätt innehåll på `/hjalmar/`, `/hjalmar/tracks/en-lat/` och `/funkma/tracks/en-lat/`. Den djupa Hjalmar-URL:en visade `x-cache: hit-fresh`.

Båda artisternas filer uppdaterades i bucketen medan edge fortfarande serverade version 1. En API-begäran med fyra exakta Hjalmar-URL:er fick startsidan och låtsidan att servera version 2. FUNKMAs låtsida låg kvar på version 1 i edge-cachen. Det verifierar att en gemensam pipeline kan tömma bara Hjalmars URL:er med en batch av exakta sökvägar.

Testprojektet, pipelinen, bucketen och testabonnemanget avvecklades. Hanterat certifikat på apex, HTTP-omdirigering, 404 och rättigheter för den slutliga origin-konfigurationen återstår att verifiera i AND-134.

## Reserv · CloudFront

Om Scaleway inte klarar routing eller isolerad cachetömning, behåll Scaleway DNS och peka apex-`ALIAS` mot en separat CloudFront-distribution. Använd privat Amazon S3 med Origin Access Control, ett DNS-validerat ACM-certifikat i `us-east-1` och en CloudFront Function för nästlade index. Invalidera `/<artist>/*` och vänta på `Completed`. AWS räknar ett jokertecken som en invalideringssökväg. De första 1 000 per månad delas av kontots distributioner. AWS anger en fri nivå för 1 TB och 10 miljoner HTTP(S)-anrop per månad på pay-as-you-go. Kontrollera kontots befintliga förbrukning. [AWS om routing](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/example_cloudfront_functions_url_rewrite_single_page_apps_section.html) · [CloudFront-priser](https://aws.amazon.com/cloudfront/pricing/) · [Invalideringspriser](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/PayingForInvalidation.html) · [ACM-förnyelse](https://docs.aws.amazon.com/acm/latest/userguide/dns-renewal-validation.html)

## OpenTofu och pilot i AND-134

- Hantera bucket, ACL och website-konfiguration samt Edge Services-pipeline med backend-, cache-, TLS-, DNS- och head-steg. Använd den befintliga Scaleway-providerkonfigurationen som referens.
- Hantera DNS-posten för apex i den befintliga Scaleway-zonen och verifiera det hanterade certifikatet. Ge CI rätt att synka Trakks-bucketen och begära cachetömning på den nya pipelinen.
- Verifiera Hjalmar över HTTPS med startsida, låtsida, assets, canonical, sitemap, ljud och 404. Publicera sedan en ändrad Hjalmar-fil och verifiera att rätt cache töms. Produktionsdomänen tas i bruk i AND-134 efter godkänt test. [AND-134](https://linear.app/ungap-ab/issue/AND-134/dns-certifikat-och-infrastruktur-for-trakksorg-opentofu)
