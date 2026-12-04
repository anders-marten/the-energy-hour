# UI-handover till Claude · Arbetsutrymmen i Trakks admin

## Uppdrag

Ta fram ett UI-förslag för arbetsutrymmen i Trakks admin på desktop och mobil. Visa hur en användare växlar arbetsutrymme, hur en ägare bjuder in en medlem och hur artistlistan visar lediga artistplatser. Utgå från nuvarande [adminvy](../admin/public/admin.html) och dess formgivning. Leveransen är en design för granskning. Implementation, Keycloak och passkeys är senare arbete.

## Produktbeslut

- Ett arbetsutrymme kan ha flera artister. Varje artist tillhör ett arbetsutrymme. En användare loggar in en gång och kan tillhöra flera arbetsutrymmen med olika roll i varje.
- Det finns två medlemsroller. **Ägare** hanterar medlemmar och registrerar artister inom gränsen. **Redaktör** kombinerar redigering och utgivning, inklusive uppladdning och ändring av redan publicerade låtar. Ägaren har även redaktörens behörigheter. Arbetsutrymmet måste alltid ha minst en ägare.
- Trakks superadmin skapar arbetsutrymmen, sätter artistgränsen och aktiverar artistsajter. De åtgärderna ligger utanför den här skissen.
- Artistgränsen gäller hela arbetsutrymmet. Varje sparad artist räknas, även en som ännu inte är publicerad. Befintliga publika artist- och låtadresser påverkas inte.

## Vyer att skissa

### 1. Header och byte av arbetsutrymme

- Placera en väljare för det aktiva arbetsutrymmet i headern, åtkomlig även från en låt och från **Jobb**. Dagens artistväljare väljer artist inom det aktiva arbetsutrymmet. Skilj reglagen visuellt så att man förstår vilket som byter arbetsutrymme och vilket som byter artist.
- Visa öppet läge med **Hjalmars arbetsutrymme · Ägare** markerat som aktivt och **FUNKMA · Redaktör** som ett annat val. Vid byte öppnas artistlistan för det valda arbetsutrymmet. Jobbvyn gäller också det utrymmet.
- Visa även fallet där användaren bara har ett arbetsutrymme. Då visas namnet utan rullgardinsmeny. På mobil kan väljaren få en egen rad om headern annars blir trång.

### 2. Artistlista och artistplatser

- Behåll artistlistan som startvy. Lägg platsinformationen intill **Ny artist**, där den hjälper användaren inför registrering. Visa exempelvis **2 av 3 artistplatser används · 1 plats kvar**.
- Skissa även fullt läge med **3 av 3 artistplatser används · Inga platser kvar**. Ägaren ser en inaktiv **Ny artist** med en synlig förklaring. Redaktören ser platsinformationen och saknar knappen.
- Behåll dagens status per artist, till exempel **Sparad** och **Publicerad**. Artistens publiceringsstatus ska kunna läsas oberoende av hur många platser som används.

### 3. Medlemmar och inbjudan

- Ge Ägare en väg från artistlistan till **Medlemmar**. **Artister** och **Medlemmar** som två vyval är utgångspunkten. Skissa medlemslistan med namn eller e-post, roll och väntande inbjudningar.
- **Bjud in medlem** öppnar en dialog med arbetsutrymmets namn, e-postadress, roll och knapparna **Avbryt** och **Skicka inbjudan**. Förvälj **Redaktör**. Visa hur rollvalet ser ut och gör konsekvensen av **Ägare** begriplig innan inbjudan skickas.
- Förslag på hjälpcopy. ”Redaktör kan redigera och publicera låtar. Ägare kan också hantera medlemmar och lägga till artister.”
- Efter skickad inbjudan visar medlemslistan adressen, vald roll och **Väntar på svar**. När mottagaren accepterar visas arbetsutrymmet i mottagarens väljare. Skissa statusen för en väntande inbjudan. Den fullständiga mottagarresan kan vänta.

## För UI-granskningen

Visa desktop och mobil för artistlistan med öppnad arbetsutrymmesväljare, ett fullt arbetsutrymme och medlemsvyn med inbjudningsdialog. Använd dagens mörka admin som visuell bas och märk exempeldata som exempel i presentationen. Visa hur reglagen fungerar med tangentbord, synlig fokusmarkering och touch. Det ska gå att avgöra vilket arbetsutrymme som är aktivt, var inbjudan hamnar och varför en ny artist kan eller inte kan registreras.
