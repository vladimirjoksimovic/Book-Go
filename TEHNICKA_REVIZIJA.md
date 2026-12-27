# Kompletna tehnička revizija projekta Book&Go

**Datum revizije:** 22.12.2026.  
**Napomena:** Revizija je izvršena isključivo čitanjem koda i pokretanjem provera (`tsc`, `eslint`, `vite build`, `bun audit`). Nijedan postojeći izvorni fajl nije menjan niti brisan.

---

## Rezime tehničkih provera i strukture

- **TypeScript (`npx tsc --noEmit`):** Prolazi bez grešaka (uz napomenu da `strict: true` nije uključen u `tsconfig.json`).
- **Firestore Rules ESLint (`npx eslint firestore.rules`):** Prolazi bez grešaka i upozorenja.
- **Production build (`npx vite build`):** Prolazi za 1,11 s, ali sa **2 upozorenja**:
  1. Glavni JS bundle `dist/assets/index-*.js` iznosi **1.206,87 kB (355,66 kB gzip)** — preko limita od 500 kB.
  2. Deprecation upozorenje za `__dirname` u `vite.config.ts` (Vite 8).
- **Bezbednost paketa (`bun audit`):** 0 poznatih ranjivosti (441 proveren paket).

**Glavna struktura projekta:**
- `server.ts` — Express server (API `/api/health`, `/api/bookings` za slanje notifikacija preko GREEN-API/Meta/CallMeBot/Viber/Webhook, dinamički `robots.txt` i `sitemap.xml`, injekcija `canonical`, GA4 i Search Console tagova u `index.html`, keširanje i serviranje `dist/`).
- `src/App.tsx` — Javni sajt + rutiranje ka `/admin` (lazy-load `AdminPanel`).
- `src/components/BookingCard.tsx` — Dvokoračni kalkulator zone/cene, Google Places autocomplete, obračun rute i slanje rezervacije.
- `src/components/RoutePreviewMap.tsx` i `src/hooks/useAutocompleteSuggestions.ts` — Google Maps prikaz rute i debounced pretraga adresa sa session tokenima.
- `src/components/AdminPanel.tsx` i `src/components/ErrorBoundary.tsx` — Zaštićeni Admin panel (Firebase Google Auth, KPI, 14-dnevni grafikon, tabela rezervacija, CSV izvoz).
- `src/data/zones.ts` i `src/data/translations.ts` — Cenovnik po zonama i prevodi (`sr`, `en`, `ru`).
- `src/firebase.ts` i `src/utils/analytics.ts` — Inicijalizacija Firebase SDK-a, snimanje događaja poseta i rezervacija u Firestore + GA4.
- `firestore.rules`, `firebase-blueprint.json`, `security_spec.md`, `firestore.rules.test.ts` — Šema i bezbednosna pravila baze.

---

## A. Ispravno implementirano – ne treba menjati

1. **Cenovna logika zona (`src/data/zones.ts`)**: Granične vrednosti su precizno i dosledno definisane (`<= 25 km` = 2.500 RSD, `25–30 km` = 2.800 RSD, `30–35 km` = 3.300 RSD, `> 35 km` = 3.500 RSD + `Math.ceil(km - 35 - 1e-8) * 75 RSD`), kurs 116 RSD/EUR i doplata 300 RSD po dodatnoj adresi.
2. **Optimizacija slika i performanse vizuala (`public/images/*.webp`, `index.html`, `src/App.tsx`)**: Sve 3 glavne slike su u WebP formatu (~403 kB ukupno), hero slika ima `preload` i `fetchPriority="high"`, donje slike imaju `loading="lazy"` i tačne dimenzije (`width`/`height`), a server šalje dugotrajni `Cache-Control` za `/images/*` i `/assets/*`.
3. **Izolacija ličnih podataka klijenata u Firestore pravilima (`firestore.rules`)**: Globalni default-deny (`allow read, write: if false`), čitanje/listanje/izmena/brisanje `/bookings` i `/analytics_events` strogo je zaključano na `isAdmin()` uz obaveznu proveru `email_verified == true`. Običan posetilac ne može pročitati nijednu tuđu rezervaciju.
4. **In-page rezervacioni tok i UX dizajn (`src/App.tsx`, `src/components/BookingCard.tsx`)**: Jasna vizuelna hijerarhija, čist mobilni i desktop raspored, 3 jezika u interfejsu, direktan pregled rute na mapi, jasan ekran potvrde (*„Šta dalje?“*) bez izbacivanja korisnika sa sajta.
5. **Bezbednost tajnih ključeva i SSRF/CSV zaštita (`server.ts`, `src/components/AdminPanel.tsx`)**: GREEN-API i ostali tokeni ostaju isključivo u serverskim environment promenljivama (`process.env`), URL-ovi webhookova se validiraju protiv SSRF-a, a CSV izvoz neutrališe formula injection (`=`, `+`, `-`, `@`).
6. **Dinamički `robots.txt`, `sitemap.xml` i server-side injekcija GA4/GSC (`server.ts`, `index.html`)**: Server automatski blokira `/admin` i `/api/` za pretraživače, generiše apsolutne URL-ove za sitemap i bezbedno validira `GA_MEASUREMENT_ID` i `GOOGLE_SITE_VERIFICATION` pre ubacivanja u HTML.

---

## B. Implementirano, ali zahteva poboljšanje

### B1. Glavni JavaScript bundle je prevelik (1,2 MB) zbog Firebase-a na početnoj stranici
- **Fajl:** `src/utils/analytics.ts`, `src/firebase.ts`, `src/App.tsx`
- **Problem:** Iako je `AdminPanel` lazy-loaded, `App.tsx` direktno uvozi `analytics.ts`, koji statički uvozi `firebase.ts` (`firebase/app`, `firebase/auth`, `firebase/firestore`). Zbog toga svaki posetilac početne stranice preuzima ceo Firebase SDK (~500+ kB) pre prikaza sajta, što je izazvalo Vite upozorenje (`1,206.87 kB`).
- **Zašto je važno:** Direktno usporava učitavanje na mobilnom internetu (4G) i obara Google PageSpeed Insights / Core Web Vitals ocenu za mobilne uređaje.
- **Predloženo rešenje:** Dinamički (lazy) učitavati Firebase Firestore modul tek nakon inicijalnog rendera (`import('../firebase')`) ili slati javnu analitiku/rezervacije kroz lagani backend endpoint, a `firebase/auth` učitavati isključivo unutar `AdminPanel.tsx`.
- **Prioritet:** Visok.

### B2. Zastareli i duplirani fajlovi u projektu i u `public/` (uključujući lični screenshot)
- **Fajlovi:** `public/assets/aistudio/` (1,4 MB — sadrži `Screenshot_20261218_210422_Chrome_9875a116.jpg`, `index-v3__1__95a123a0.html`, stari JPG), `public/bookandgo.html` (94 kB), `src/assets/images/` (3,4 MB nekorišćenih JPG slika), `vite.config.ts`
- **Problem:** Sve u `public/` je javno dostupno preko interneta (uključujući screenshot telefona i staru HTML verziju sajta `bookandgo.html` koja nema Admin/Firebase logiku i može praviti SEO duplikat). Takođe `vite.config.ts` u `dist/` kopira 3,4 MB nekorišćenih JPG slika iz `src/assets/images/`.
- **Zašto je važno:** Curenje nepotrebnih/privatnih fajlova na javnom webu, rizik SEO duplog sadržaja i nepotrebno uvećavanje produkcijskog builda.
- **Predloženo rešenje:** Ukloniti nekorišćene fajlove iz `public/assets/aistudio/` i `src/assets/images/`, odlučiti da li se `public/bookandgo.html` uklanja iz javnog `public/` foldera, i ukloniti suvišne statičke kopije `public/robots.txt` / `public/sitemap.xml` (ili ih uskladiti sa `server.ts`).
- **Prioritet:** Visok.

### B3. Nevalidiran format telefona i prošlog vremena za današnji datum
- **Fajl:** `src/components/BookingCard.tsx`, `server.ts`, `firestore.rules`
- **Problem:** Polje telefona prihvata bilo kojih 6+ karaktera (npr. `"aaaaaa"` prolazi validaciju). Takođe, za današnji datum moguće je zakazati vreme koje je već prošlo (npr. u 20:00 zakazati za 08:00 istog dana), a backend ne proverava da datum nije u prošlosti.
- **Zašto je važno:** Pogrešan ili nepostojeći broj telefona znači da vozač ne može da kontaktira putnika na WhatsApp/Viber; pogrešno vreme stvara operativnu zabunu.
- **Predloženo rešenje:** Uvesti validaciju broja telefona (8–15 cifara, dozvoljeni `+`, razmaci, crtice) na frontendu i backendu, i upozorenje/validaciju da termin ne može biti u prošlosti.
- **Prioritet:** Visok.

### B4. Dodatna stajanja usput se ne uračunavaju u rutu i nisu obavezna kada se izaberu
- **Fajl:** `src/components/BookingCard.tsx`
- **Problem:** Ako putnik izabere 1–3 dodatne adrese (+300 RSD svaka), polja za unos tih adresa nisu obavezna, nemaju Google Places autocomplete, i ne ulaze u Google Routes obračun kilometraže (`intermediates`) — ruta se računa samo od glavne adrese do aerodroma.
- **Zašto je važno:** Putnik može zakazati dodatno stajanje bez upisane adrese ili sa velikim zaobilaskom koji realno menja zonu (npr. prelazak iz Zone 1 u Zonu 2/3).
- **Predloženo rešenje:** Učiniti unos dodatnih adresa obaveznim kada je `extraStopsCount > 0` (uz opcionu odluku vlasnika da li dodatna stajanja ulaze i u kilometražu ili ostaje fiksno +300 RSD).
- **Prioritet:** Srednji.

### B5. Google Maps konfiguracija: `DEMO_MAP_ID`, nedostatak fallback-a i poruka o kvoti za krajnje korisnike
- **Fajl:** `src/components/RoutePreviewMap.tsx`, `src/App.tsx`, `src/components/BookingCard.tsx`, `.env.example`
- **Problem:**
  - `RoutePreviewMap.tsx` koristi placeholder `mapId="DEMO_MAP_ID"`.
  - Ako Google Maps API privremeno ne radi, ključ nije podešen ili kvota istekne, korisnik uopšte **ne može da pošalje rezervaciju** (kalkulator ga blokira).
  - `App.tsx` (linija 138) u slučaju kvote prikazuje englesku poruku za programere (*"If you are the app owner, visit maps developer site..."*) direktno putnicima.
  - `VITE_GOOGLE_MAPS_API_KEY` nije naveden u `.env.example`.
- **Zašto je važno:** Ako Maps privremeno zakaže, sajt gubi sve rezervacije umesto da ponudi rezervni način upita/zakazivanja.
- **Predloženo rešenje:** Zameniti `DEMO_MAP_ID` pravim Map ID-jem (ili standardnom mapom bez AdvancedMarker zavisnosti ako nije potreban), sakriti tehničku developersku poruku od putnika i prikazati kulturni rezervni ekran (ručni unos adrese + brzi WhatsApp/Viber/poziv ili slanje upita za ponudu). Dodati `VITE_GOOGLE_MAPS_API_KEY` u `.env.example` i ograničiti API ključ u Google Cloud konzoli na domen sajta (HTTP Referrer restriction).
- **Prioritet:** Visok.

### B6. Limiti i mobilni prikaz u Admin panelu
- **Fajl:** `src/components/AdminPanel.tsx`
- **Problem:**
  - Upiti su fiksno ograničeni na `limit(200)` za rezervacije i `limit(1000)` za događaje bez paginacije (*„Učitaj još“*) — čim sajt pređe ~33 posete dnevno (1.000 mesečno) ili 200 ukupnih vožnji, statistika će prestati da prikazuje starije podatke i potcenjivaće brojke.
  - 14-dnevni grafikon (`grid-cols-14`) na uskim ekranima telefona (~360px) sabija datume jedne preko drugih.
  - Filter perioda (`Danas / 7 dana / 30 dana`) filtrira rezervacije po datumu *kreiranja* (`day`), a ne omogućava pregled *predstojećih vožnji zakazanih za danas/sutra* (`date`).
- **Zašto je važno:** Vlasnik na telefonu najčešće želi da vidi „koje vožnje imam danas i sutra“ i tačne mesečne brojeve bez gornjeg plafona od 1.000 događaja.
- **Predloženo rešenje:** Uvesti dnevne agregatne dokumente (`daily_stats/YYYY-MM-DD`) za tačne neograničene brojeve poseta, paginaciju za tabelu rezervacija, horizontalni scroll ili 7-dnevni prikaz grafikona na mobilnom, i brzi filter *„Vožnje danas / Sutra / Predstojeće“*.
- **Prioritet:** Srednji.

### B7. SEO i višejezičnost: nedostatak URL-ova po jezicima, `og:url` u raw HTML-u i neprevedene recenzije
- **Fajl:** `index.html`, `server.ts`, `src/App.tsx`, `src/data/translations.ts`
- **Problem:**
  - Promena jezika (`SR / EN / RU`) radi samo u React memoriji na istoj adresi `/`. Google bot indeksira samo srpski tekst — engleski i ruski kupci na Google pretrazi (npr. *"Belgrade airport transfer"*) ne mogu naći englesku/rusku verziju stranice jer nema `/en`, `/ru` ruta ni `hreflang` tagova.
  - `server.ts` ne ubacuje `<meta property="og:url">` u inicijalni HTML (dodaje ga tek JS u browseru), a JSON-LD `TaxiService` nema polje `"url"`.
  - 3 prikazane Google recenzije (`REVIEWS` u `App.tsx`) su uvek na srpskom čak i na EN/RU verziji, a `"ratingCount": "24"` u `index.html` je statički upisano (treba da odgovara stvarnom broju recenzija na Google Business profilu).
- **Zašto je važno:** Veliki deo profitabilnih aerodromskih transfera dolazi od stranih putnika koji pretražuju na engleskom jeziku.
- **Predloženo rešenje:** Dodati zasebne rute `/`, `/en`, `/ru` sa server-side lokalizovanim `<title>`, `description`, `og:url`, `hreflang` tagovima i ažuriranim `sitemap.xml`; uskladiti broj recenzija u Schema.org sa stvarnim Google profilom.
- **Prioritet:** Srednji.

### B8. Nekorišćeni paketi, nekorišćeni ključevi prevoda i neaktivan test fajl
- **Fajlovi:** `package.json`, `metadata.json`, `tsconfig.json`, `src/data/translations.ts`, `firestore.rules.test.ts`, `vite.config.ts`
- **Problem:**
  - `@google/genai` i `autoprefixer` su instalirani u `package.json`, a nigde se ne koriste (`eslint` i `@firebase/eslint-plugin-security-rules` su u `dependencies` umesto `devDependencies`).
  - `src/data/translations.ts` sadrži 16 nekorišćenih ključeva iz stare verzije (kopiranje poruke, otvaranje WhatsApp prozora itd.) u sva 3 jezika.
  - `tsconfig.json` nema `"strict": true`.
  - `firestore.rules.test.ts` sadrži samo statički niz test slučajeva, bez stvarnog izvršavanja nad Firebase Emulatorom.
  - `src/components/BookingCard.tsx` nudi `0–4` komada prtljaga dok backend i pravila dozvoljavaju `0–10` (blaga nedoslednost).
- **Zašto je važno:** Čistija baza koda, manji rizik od bagova pri proširenju i lakše održavanje.
- **Predloženo rešenje:** Očistiti neiskorišćene zavisnosti i prevode, uključiti `strict: true`, zameniti `__dirname` u `vite.config.ts` sa `import.meta.dirname` i povezati `firestore.rules.test.ts` na pravi test runner.
- **Prioritet:** Nizak.

---

## C. Kritični problemi koje treba rešiti pre objavljivanja

### C1. Korisnik dobija potvrdu rezervacije i kada snimanje u Firestore ILI slanje notifikacije zakaže
- **Fajl:** `src/components/BookingCard.tsx` (linije 468–492), `src/utils/analytics.ts` (linije 212–218), `server.ts` (linije 402–450)
- **Problem:**
  1. `BookingCard.tsx` prvo prikaže korisniku zelenu potvrdu *„Zahtev za rezervaciju je uspešno poslat“*, a tek onda asinhrono (`void saveBookingToFirestore(...)`) pokuša da upiše rezervaciju u Firestore, pri čemu `saveBookingToFirestore` tiho proguta svaku grešku.
  2. `server.ts` na `POST /api/bookings` vraća `HTTP 200 { ok: true }` **čak i kada `deliveredVia` ostane prazan niz `[]`** (npr. GREEN-API je pao, istekla je sesija na telefonu ili nije konfigurisan nijedan kanal).
- **Zašto je važno:** Ovo je najveći poslovni rizik — putnik dobije broj zahteva `#BG-XXXXXX` i misli da ga čeka auto za aerodrom, a rezervacija nije ni u Admin panelu ni na vašem WhatsApp-u.
- **Predloženo rešenje:**
  - U `BookingCard.tsx` obavezno sačekati (`await`) rezultat upisa u Firestore i proveriti da je **barem jedan** pouzdan kanal (baza i/ili notifikacija) stvarno uspeo pre prikaza potvrde; u suprotnom prikazati jasnu poruku sa direktnim dugmetom za slanje na WhatsApp/poziv sa već pripremljenim tekstom rezervacije.
  - U `server.ts` vratiti `delivered: deliveredVia.length > 0` (i status `503` ili jasno upozorenje ako nijedan kanal isporuke nije uspeo) + dodati rezervni **email fallback** na `bookandgoservicenow@gmail.com` ako GREEN-API zakaže.
- **Prioritet:** **KRITIČAN.**

### C2. Backend i Firestore veruju kilometraži i ceni koju pošalje pregledač (nema serverskog obračuna cene)
- **Fajl:** `server.ts` (linije 125–151), `firestore.rules` (linije 83–85)
- **Problem:** `POST /api/bookings` i `firestore.rules` samo proveravaju da je `totalRsd` između 1.000 i 200.000 RSD, bez provere da li cena zaista odgovara formuli zona za datu adresu/kilometražu i broj dodatnih stajanja. Svako ko pošalje direktan HTTP zahtev može upisati npr. 80 km vožnje po ceni od 1.000 RSD.
- **Zašto je važno:** Manipulacija cenama i lažni podaci u rezervacijama i finansijskoj statistici Admin panela.
- **Predloženo rešenje:**
  1. Na backendu (`server.ts`) uvek samostalno preračunati rutu/kilometražu preko Google Routes API-ja (ili minimalno validirati formulu `calculateFareFromKm(distanceKm, extraStopsCount)` iz zajedničkog modula `zones.ts`) i ignorisati klijentski `totalRsd`/`approxEur`.
  2. U `firestore.rules` pooštriti validaciju ili premestiti upis rezervacija tako da cena bude matematički usklađena sa zonom i kilometražom.
- **Prioritet:** **KRITIČAN.**

### C3. Nezaštićen direktan upis u Firestore (`bookings` i `analytics_events`) i memorijski rate-limiter koji se resetuje
- **Fajl:** `firestore.rules` (linije 128–157), `server.ts` (linije 39–54)
- **Problem:**
  1. Pošto javni posetioci nisu ulogovani, `firestore.rules` dozvoljava bilo kome na internetu da direktno kreira neograničen broj dokumenata u `/bookings` i `/analytics_events` bez ikakvog ograničenja brzine (zaobilazeći `server.ts`). Jedna skripta za par minuta može napuniti Admin panel sa 10.000 lažnih rezervacija i potrošiti dnevnu besplatnu Firebase kvotu (40.000 upisa).
  2. Rate-limiter u `server.ts` (`ipHits = new Map()`) čuva se samo u RAM memoriji — briše se pri svakom restartu ili skaliranju na Cloud Run-u i nema čišćenje starih IP adresa.
- **Zašto je važno:** Direktna izloženost spam napadima, lažnim WhatsApp notifikacijama i potencijalnom gašenju baze zbog prekoračenja kvote.
- **Predloženo rešenje:** Uvesti **Firebase App Check** (reCAPTCHA Enterprise/v3) za Firestore i/ili Cloudflare Turnstile / honeypot polje na formi za rezervaciju, očistiti `ipHits` mapu periodično (ili prebaciti rate-limit na trajno skladište/Upstash/Firestore brojač) i ograničiti broj zahteva po broju telefona + IP adresi.
- **Prioritet:** **KRITIČAN.**

### C4. Rizik od duplih rezervacija (nema idempotentnosti niti provere duplikata)
- **Fajl:** `src/components/BookingCard.tsx`, `server.ts`
- **Problem:** Ako je internet korisnika spor ili se veza prekine u trenutku slanja, korisnik klikne ponovo — server svaki put generiše novu šifru `#BG-...`, šalje duplu WhatsApp poruku i pravi dupli unos u bazi. Nema `idempotencyKey` mehanizma ni detekcije iste rezervacije (isti telefon + datum + vreme).
- **Zašto je važno:** Duple vožnje u rasporedu, zbunjeni vozači i loš utisak kod klijenata.
- **Predloženo rešenje:** Generisati stabilan `idempotencyKey` po izračunatoj ruti/formi na klijentu i na serveru odbaciti/vratiti postojeći `bookingId` ako stigne identičan zahtev u roku od 5–10 minuta.
- **Prioritet:** **KRITIČAN.**

---

## D. Funkcionalnosti koje potpuno nedostaju

1. **Rezervni kanal obaveštavanja (Email fallback na `bookandgoservicenow@gmail.com`)** *(Prioritet: Visok)*
   - **Gde nedostaje:** `server.ts`
   - **Zašto je važno:** Ako GREEN-API (nezvanični WhatsApp gateway) ikada privremeno izgubi vezu sa telefonom, vlasnik trenutno nema nijedan rezervni kanal obaveštenja. Automatski email na `bookandgoservicenow@gmail.com` za svaku rezervaciju (ili bar kada WhatsApp ne uspe) daje 100% sigurnost prijema.
2. **Ručni unos i izmena detalja rezervacije u Admin panelu** *(Prioritet: Visok)*
   - **Gde nedostaje:** `src/components/AdminPanel.tsx`, `firestore.rules`
   - **Zašto je važno:** Kada klijent pozove telefonom ili se javi direktno na WhatsApp (bez kalkulatora), vlasnik ne može da upiše tu vožnju u sistem, niti može da izmeni vreme/datum/broj leta ako se let pomeri (`firestore.rules` trenutno dozvoljava izmenu samo `status` i `notes`).
3. **Evidencija klijenata (CRM / stalni putnici)** *(Prioritet: Srednji)*
   - **Gde nedostaje:** `src/components/AdminPanel.tsx`
   - **Zašto je važno:** Ne postoji pregled klijenata grupisan po broju telefona (koliko puta je klijent vozio sa Book&Go, ukupan promet, istorija adresa, napomene za VIP/korporativne klijente).
4. **Povezivanje izvora posete sa stvarnom rezervacijom (Attribution / ROI)** *(Prioritet: Srednji)*
   - **Gde nedostaje:** `src/components/BookingCard.tsx`, `src/utils/analytics.ts`, `firestore.rules`, `src/components/AdminPanel.tsx`
   - **Zašto je važno:** Trenutno vidite odakle su došle *posete* (Google, Instagram, Facebook), ali u rezervaciji ne piše preko kog kanala je taj konkretan putnik došao — ne možete meriti da li se Google Ads ili Instagram reklama isplati.
5. **Upravljanje dodatnim administratorima/dispečerima u Admin panelu** *(Prioritet: Nizak)*
   - **Gde nedostaje:** `src/components/AdminPanel.tsx`
   - **Zašto je važno:** Kolekcija `/admins` postoji u bazi i pravilima, ali u interfejsu nema ekrana da vlasnik doda ili ukloni drugog dispečera bez ulaska u Firebase konzolu.
6. **Politika privatnosti i Uslovi korišćenja (GDPR / ZZPL)** *(Prioritet: Srednji)*
   - **Gde nedostaje:** `src/App.tsx` (futer i modal/stranica)
   - **Zašto je važno:** Sajt prikuplja ime, prezime, telefon, adrese i koristi analitiku; pravna zaštita poslovanja i uslov za Google Ads / profesionalno poslovanje.

---

## E. Predlozi novih funkcionalnosti za profesionalni poslovni sistem

1. **Dnevni raspored vožnji (Kalendar / „Danas i Sutra“ pogled)** — poseban operativni tab u Admin panelu sortiran hronološki po satu polaska/sletanja sa brzim linkom za praćenje broja leta (npr. FlightRadar24 / FlightAware) jednim klikom.
2. **Povratni transfer (Round-trip) u kalkulatoru** — opcija da putnik u jednoj rezervaciji zakaže i odlazak i povratak sa aerodroma (dva termina, automatski sabrana cena).
3. **Podsetnici za vozača/vlasnika** — automatski dnevni rezime ili podsetnik 60 min pre zakazane vožnje (idealno za noćne/ranojutarnje transfere u 03:00–05:00).
4. **Automatska potvrda za klijenta i evidencija načina plaćanja** — polje u Admin panelu da pri zatvaranju vožnje (*Završeno*) vlasnik označi kako je plaćeno (*Gotovina / Kartica / IPS QR / eFaktura SEF*) radi lakšeg knjigovodstva i obračuna po mesecima.
5. **Upravljanje vozačima i vozilima** — dodela konkretnog vozača/registarskog broja vožnji u Admin panelu, što automatski popunjava WhatsApp/Viber poruku putniku pri sletanju (*„Vozač Marko, Škoda Octavia BG-123-AB“*).
6. **PWA (instalacija Admin panela na telefon kao aplikacija)** — ikonica Book&Go Admin na početnom ekranu telefona za trenutni pristup bez kucanja adrese.

---

## Predloženi redosled implementacije (po fazama)

1. **Faza 1 — Pouzdanost rezervacija i bezbednost (OBAVEZNO pre objave na domenu):**
   - Popravka `BookingCard.tsx` + `analytics.ts` + `server.ts` da korisnik dobije potvrdu tek nakon uspešnog čuvanja i isporuke (C1) + dodavanje Email fallback-a na `bookandgoservicenow@gmail.com` (D1).
   - Serverski obračun i verifikacija cene/zone (C2) + validacija telefona i budućeg termina (B3) + zaštita od duplih rezervacija (C4).
   - Zaštita od spama (Firebase App Check / honeypot + otporan rate-limiter) (C3).
   - Uklanjanje privatnog screenshota i nepotrebnih fajlova iz `public/assets/aistudio/`, `src/assets/images/` i provera `public/bookandgo.html` (B2).

2. **Faza 2 — Brzina učitavanja i otpornost na greške:**
   - Razdvajanje Firebase SDK-a iz početnog bundle-a (spuštanje JS-a sa 1,2 MB na ~300–400 kB za maksimalan PageSpeed na mobilnom) (B1).
   - Rezervni režim rezervacije ako Google Maps ne radi + zamena `DEMO_MAP_ID` i skrivanje tehničke quota poruke od putnika (B5).
   - Čišćenje nekorišćenih zavisnosti, prevoda, `strict: true` i Vite upozorenja (B8).

3. **Faza 3 — Nadogradnja Admin panela za svakodnevni rad:**
   - Dnevni raspored (*Vožnje danas / Sutra*), ručni unos telefonskih rezervacija i izmena termina/leta/cene (D2, B6).
   - Evidencija stalnih klijenata (CRM po broju telefona) i beleženje načina plaćanja za knjigovodstvo (D3, E4).
   - Paginacija i dnevni agregati poseta (uklanjanje limita od 200/1.000) + mobilni prikaz grafikona (B6) + praćenje izvora po rezervaciji (D4).

4. **Faza 4 — Višejezični SEO i pravna spremnost (uz povezivanje domena):**
   - Zasebne URL rute `/`, `/en`, `/ru` sa `hreflang`, server-side `og:url` i lokalizovanim SEO metapodacima (B7).
   - Politika privatnosti i Uslovi korišćenja (D6).
   - Aktivacija `GA_MEASUREMENT_ID`, `GOOGLE_SITE_VERIFICATION`, provera u Google Search Console i PageSpeed test na konačnom domenu.
