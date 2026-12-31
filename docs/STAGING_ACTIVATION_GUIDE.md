# Book&Go — Vodič za aktivaciju Staging okruženja (`bookandgo-staging`), Firestore Emulatora i Live E2E provere

Ovaj dokument je namenjen ovlašćenom vlasniku sa pristupom Google Cloud Console-u i Firebase Console-u. Sve lokalne kodne, build, bezbednosne, izolacione i CI provere (Release Gate 28/28 PASS + GitHub Actions 11P Run #52737265752: Test A/B `workerd`, Test C Firestore Emulator JDK 25, Test D/E regresija i izolacija) već su završene. Preostali koraci ispod zahtevaju autentičan GCP/Firebase nalog i (za Cloud Run / Maps / Routes / Secret Manager) aktivan billing na staging projektu.

**STROGO PRAVILO:** Ovaj vodič odnosi se ISKLJUČIVO na staging projekat **`bookandgo-staging`** (`596570814601`). Produkcija (`bookandgo.rs`) se ne dira dok se ne završi ceo Live Staging E2E plan i dok vlasnik naknadno ne da izričito GO odobrenje za produkciju.

---

## 1. Ciljni Staging parametri (usklađeni sa `server/runtimeConfig.ts` i `Dockerfile`)

| Parametar | Tačna vrednost |
| --- | --- |
| Firebase / GCP Project ID | `bookandgo-staging` |
| Project Number | `596570814601` |
| Firestore Database ID | `(default)` |
| Firestore Region | `eur3` |
| Cloud Run Region | `europe-west1` |
| Runtime Service Account | `bookandgo-staging-runtime@bookandgo-staging.iam.gserviceaccount.com` |
| Minimalne IAM uloge SA | `roles/datastore.user`, `roles/secretmanager.secretAccessor`, `roles/logging.logWriter` |
| Obavezni runtime mod | `NODE_ENV=production`, `APP_ENV=staging`, `NOTIFICATION_MODE=sandbox`, `ENABLE_GCP_METADATA_AUTH=true` |
| Owner Admin Email | `vladimirjoksimovic986@gmail.com` |
| CMS režim (Zadatak 11K) | Trajno isključen fail-closed (`HTTP 410 Gone`, `cmsDisabled: true`) |
| Turnstile / App Check | Opciono na staging-u (`REQUIRE_TURNSTILE=false`, `REQUIRE_FIREBASE_APP_CHECK=false`; po želji se uključuje nakon dodavanja odgovarajućih ključeva) |

---

## 2. Pokretanje Firebase Local Emulator Suite (JDK 25 + Node 22, bez billing-a)

Firebase CLI `15.x` + Firestore Emulator zahteva **Java JDK 25** (potvrđeno u GitHub Actions workflow-u `.github/workflows/bookandgo-cloudflare-11p.yml`). U Google AI Studio kontejneru Java nije instalirana (`java: not found`), pa se emulator izvršava u GitHub Actions CI ili na računaru vlasnika:

### Lokalno izvršavanje (macOS / Linux / Windows)
1. Instalirati **Temurin Java JDK 25** i **Node.js 22**, pa proveriti verzije:
   ```bash
   java -version
   node -v
   firebase --version
   npx eslint firestore.rules
   ```
2. Pokrenuti kompletnu automatizovanu 34-provernu matricu nad stvarnim Firestore emulatorom (`demo-bookandgo-rules`, bez cloud poziva i bez billing-a):
   ```bash
   npx tsx scripts/run-firestore-emulator-11p.ts
   ```
3. Alternativno, ručno pokretanje samo emulatora ili test skripte:
   ```bash
   firebase emulators:exec --only firestore --project demo-bookandgo-rules \
     "npx tsx scripts/test-firestore-security-rules.ts"
   ```

### CI izvršavanje (postojeći GitHub Actions workflow)
Postojeći workflow `.github/workflows/bookandgo-cloudflare-11p.yml` (ručni `workflow_dispatch`, bez tajni, bez deploy-a) izvršava:
- **Test A & B:** stvarni Cloudflare `workerd` runtime smoke + CPU/latency benchmark;
- **Test C:** stvarni Firebase Firestore Local Emulator sa **Temurin JDK 25** (`scripts/run-firestore-emulator-11p.ts` — 34/34 provere);
- **Test D & E:** Release Gate regresione provere + izolacija.

---

## 3. Tačan redosled komandi za Staging aktivaciju (`bookandgo-staging`)

Sve komande ispod izvršava isključivo ovlašćeni vlasnik na svom računaru / Cloud Shell-u nakon autentifikacije (`gcloud auth login`, `firebase login`). Nikada ne unositi prave tajne u git, fajlove repozitorijuma ili razgovore.

### Korak 3.1 — Aktivacija billing-a i potrebnih GCP API-ja (zahteva billing na `bookandgo-staging`)
1. U Google Cloud Console -> Billing povezati billing nalog za projekat **`bookandgo-staging`** (preporuka: postaviti Budget Alert odmah pri aktivaciji).
2. Uključiti samo potrebne API servise:
   ```bash
   gcloud config set project bookandgo-staging

   gcloud services enable \
     run.googleapis.com \
     artifactregistry.googleapis.com \
     cloudbuild.googleapis.com \
     secretmanager.googleapis.com \
     firestore.googleapis.com \
     routes.googleapis.com \
     maps-backend.googleapis.com \
     places.googleapis.com \
     --project=bookandgo-staging
   ```

### Korak 3.2 — Artifact Registry repozitorijum i namenski Runtime Service Account + minimalni IAM
```bash
gcloud artifacts repositories create bookandgo \
  --repository-format=docker \
  --location=europe-west1 \
  --description="Book&Go container images (staging)" \
  --project=bookandgo-staging

gcloud iam service-accounts create bookandgo-staging-runtime \
  --display-name="Book&Go Staging Cloud Run Runtime SA" \
  --project=bookandgo-staging

for ROLE in \
  roles/datastore.user \
  roles/secretmanager.secretAccessor \
  roles/logging.logWriter; do
  gcloud projects add-iam-policy-binding bookandgo-staging \
    --member="serviceAccount:bookandgo-staging-runtime@bookandgo-staging.iam.gserviceaccount.com" \
    --role="${ROLE}"
done
```
*(Ne koristiti default Compute Engine Service Account i ne dodeljivati `roles/owner` ili `roles/editor`.)*

### Korak 3.3 — Firebase Authentication, Firestore pravila i Web App konfiguracija
1. **Firebase Console (`bookandgo-staging`):**
   - **Firestore Database:** potvrditi postojanje baze `(default)` u regionu `eur3`.
   - **Authentication -> Sign-in method:** uključiti **Google** provider.
   - **Project Settings -> Your apps (Web app):** preuzeti javne staging vrednosti:
     - `VITE_FIREBASE_API_KEY`
     - `VITE_FIREBASE_AUTH_DOMAIN` (`bookandgo-staging.firebaseapp.com`)
     - `VITE_FIREBASE_PROJECT_ID` (`bookandgo-staging`)
     - `VITE_FIREBASE_STORAGE_BUCKET` (`bookandgo-staging.firebasestorage.app`)
     - `VITE_FIREBASE_MESSAGING_SENDER_ID` (`596570814601`)
     - `VITE_FIREBASE_APP_ID` (`1:596570814601:web:...`)
     - `VITE_FIREBASE_DATABASE_ID` (`(default)`)
   - **Nikada** ne koristiti vrednosti iz `firebase-applet-config.json` (`Dockerfile` + `server/frontendFirebaseConfig.ts` fail-fast blokiraju AI Studio sandbox).
2. **Deploy Firestore pravila (uvek eksplicitni `--project bookandgo-staging`):**
   ```bash
   firebase login
   firebase deploy --only firestore:rules --project bookandgo-staging
   ```

### Korak 3.4 — Razdvajanje dva Google Maps / Routes API ključa (obavezno)
1. **Javni klijentski ključ (`VITE_GOOGLE_MAPS_API_KEY` — ugrađuje se u browser bundle):**
   - **Application restriction:** *Websites (HTTP referrers)* -> ograničiti isključivo na staging domene (npr. `https://bookandgo-staging-*.europe-west1.run.app/*`, `https://staging.bookandgo.rs/*`; bez `bookandgo.rs`).
   - **API restrictions:** isključivo `Maps JavaScript API`, `Places API (New)`, `Routes API`.
2. **Serverski ključ (`GOOGLE_MAPS_SERVER_API_KEY` — isključivo u Secret Manager-u):**
   - Mora biti **različit** od `VITE_GOOGLE_MAPS_API_KEY`.
   - **API restrictions:** isključivo `Routes API`.
   - **Application restriction:** bez HTTP referrer ograničenja (pozive šalje Cloud Run backend).

### Korak 3.5 — Kreiranje staging tajni u Google Secret Manager-u (bez čuvanja u fajlovima)
Svaka od 3 kriptografske tajne mora imati najmanje 32 karaktera i biti **međusobno različita** (i različita od budućih produkcionih tajni):
```bash
openssl rand -hex 32 | gcloud secrets create QUOTE_SIGNING_SECRET --data-file=- --project=bookandgo-staging
openssl rand -hex 32 | gcloud secrets create QUEUE_ENCRYPTION_KEY --data-file=- --project=bookandgo-staging
openssl rand -hex 32 | gcloud secrets create RATE_LIMIT_HASH_SALT --data-file=- --project=bookandgo-staging

# Uneti stvarni serverski Google Routes API ključ bez upisa u shell istoriju:
printf '%s' "<STAGING_SERVER_ROUTES_API_KEY>" | \
  gcloud secrets create GOOGLE_MAPS_SERVER_API_KEY --data-file=- --project=bookandgo-staging
```
*(Opciono, samo ako se na staging-u uključuje Turnstile: kreirati `TURNSTILE_SECRET_KEY` min. 20 karaktera. Na staging-u NE dodavati produkcione Resend/SMTP/WhatsApp/Viber ključeve i OBAVEZNO zadržati `NOTIFICATION_MODE=sandbox`.)*

### Korak 3.6 — Docker Build & Cloud Run Staging Deploy
```bash
gcloud auth configure-docker europe-west1-docker.pkg.dev

docker build \
  --build-arg APP_ENV=staging \
  --build-arg VITE_FIREBASE_API_KEY="<STAGING_WEB_API_KEY>" \
  --build-arg VITE_FIREBASE_AUTH_DOMAIN="bookandgo-staging.firebaseapp.com" \
  --build-arg VITE_FIREBASE_PROJECT_ID="bookandgo-staging" \
  --build-arg VITE_FIREBASE_STORAGE_BUCKET="bookandgo-staging.firebasestorage.app" \
  --build-arg VITE_FIREBASE_MESSAGING_SENDER_ID="596570814601" \
  --build-arg VITE_FIREBASE_APP_ID="<STAGING_WEB_APP_ID>" \
  --build-arg VITE_FIREBASE_DATABASE_ID="(default)" \
  --build-arg VITE_GOOGLE_MAPS_API_KEY="<STAGING_BROWSER_MAPS_KEY>" \
  -t europe-west1-docker.pkg.dev/bookandgo-staging/bookandgo/web:staging-rc1 .

docker push europe-west1-docker.pkg.dev/bookandgo-staging/bookandgo/web:staging-rc1

gcloud run deploy bookandgo-staging \
  --project=bookandgo-staging \
  --region=europe-west1 \
  --image=europe-west1-docker.pkg.dev/bookandgo-staging/bookandgo/web:staging-rc1 \
  --service-account=bookandgo-staging-runtime@bookandgo-staging.iam.gserviceaccount.com \
  --allow-unauthenticated \
  --set-env-vars="NODE_ENV=production,APP_ENV=staging,NOTIFICATION_MODE=sandbox,ENABLE_GCP_METADATA_AUTH=true,FIREBASE_PROJECT_ID=bookandgo-staging,FIREBASE_PROJECT_NUMBER=596570814601,FIREBASE_DATABASE_ID=(default),OWNER_ADMIN_EMAIL=vladimirjoksimovic986@gmail.com,REQUIRE_SERVER_ROUTE_VERIFICATION=true,REQUIRE_TURNSTILE=false,REQUIRE_FIREBASE_APP_CHECK=false" \
  --set-secrets="QUOTE_SIGNING_SECRET=QUOTE_SIGNING_SECRET:latest,QUEUE_ENCRYPTION_KEY=QUEUE_ENCRYPTION_KEY:latest,RATE_LIMIT_HASH_SALT=RATE_LIMIT_HASH_SALT:latest,GOOGLE_MAPS_SERVER_API_KEY=GOOGLE_MAPS_SERVER_API_KEY:latest"
```
Nakon prvog deploy-a preuzeti stvarni `<STAGING_RUN_URL>`, zatim:
1. Ažurirati `APP_URL` i `ALLOWED_ORIGINS` na Cloud Run servisu (ostaviti `PUBLIC_SITE_URL` prazno):
   ```bash
   gcloud run services update bookandgo-staging \
     --project=bookandgo-staging \
     --region=europe-west1 \
     --update-env-vars="APP_URL=<STAGING_RUN_URL>,ALLOWED_ORIGINS=<STAGING_RUN_URL>"
   ```
2. Dodati hostname iz `<STAGING_RUN_URL>` u:
   - **Firebase Console -> Authentication -> Settings -> Authorized domains**;
   - **Google Cloud Console -> Credentials -> `VITE_GOOGLE_MAPS_API_KEY` HTTP referrers**.

---

## 4. Kompletan 17-tačni Live Staging E2E Plan verifikacije

*Napomena: lokalni testovi (`verify-release-candidate.ts`) i CI testovi (GitHub Actions 11P) potvrđuju kod i lokalne/emulirane runtime-ove, ali NE zamenjuju sledećih 17 stvarnih staging provera nad živim GCP/Firebase/Google Maps servisima.*

| # | Oblast provere | Očekivani rezultat | Konkretan dokaz uspeha |
| --- | --- | --- | --- |
| 1 | **Firebase Auth Google Sign-In** | Prijava na `<STAGING_RUN_URL>/admin` sa `vladimirjoksimovic986@gmail.com` uspeva; neovlašćen nalog dobija `403`. | Učitan Admin Dashboard bez greške u konzoli; drugi nalog odbijen. |
| 2 | **Kreiranje i pregled rezervacije** | Korisnik kreira rezervaciju sa adrese do BEG i dobija `BG-XXXXXX` potvrdu. | HTTP `201`, prikazan ID `BG-XXXXXX`, vidljivo u Admin -> Rezervacije. |
| 3 | **Server-side kalkulator i Google Routes API** | `POST /api/quote` poziva pravi Google Routes API preko `GOOGLE_MAPS_SERVER_API_KEY`. | Odgovor `200`, `distanceKm` iz Routes API-ja, `serverVerified: true`. |
| 4 | **Provera zona i cenovnih granica** | Tačan obračun: `<=25 km = 2.500`, `>25–28 = 2.800`, `>28–32 = 3.300`, `>32 = 3.500 + 75/km`. | 4 test adrese (Z1, Z2, Z3, Z4+) daju tačne RSD/EUR iznose u UI i na serveru. |
| 5 | **Dodatne stanice** | 1–3 dodatne stanice menjaju stvarnu rutu i dodaju `+300 RSD` po stanici; >3 odbijeno. | Zbir cena i redosled stanica tačni na mapi, u ponudi i u snimljenoj rezervaciji. |
| 6 | **Quote token i rok važenja** | Izmena adrese/cene u zahtevu ili istekao/neispravan `quoteToken` biva odbijen (`400`). | Server odbija manipulisan payload; validan token prolazi. |
| 7 | **Firestore čuvanje rezervacija** | Dokument upisan u `bookandgo-staging/(default)/bookings/BG-*` putem IAM SA; anonimni REST `POST` -> `403`. | Dokument vidljiv u Firestore Console; `curl -X POST` bez IAM-a vraća `403 PERMISSION_DENIED`. |
| 8 | **Sprečavanje duplih rezervacija** | Ponovljen zahtev sa istim `idempotencyKey` vraća postojeći `BG-XXXXXX` bez duplikata. | Samo 1 dokument u `/bookings` i 1 ključ u `/booking_idempotency`. |
| 9 | **Notification Queue** | Kreirana rezervacija atomski upisuje enkriptovan posao u `/notification_queue` (AES-256-GCM). | Dokument prisutan u `/notification_queue` bez plaintext PII, status `sent` u sandbox-u. |
| 10 | **Sandbox obaveštenja** | `NOTIFICATION_MODE=sandbox` beleži simuliranu isporuku u `/booking_notifications`; 0 stvarnih poruka. | Nijedan stvarni email/WhatsApp/Viber nije poslat; Admin -> Notifikacije prikazuje sandbox status. |
| 11 | **Admin login i operativne funkcije** | Svih 5 tabova rade (Pregled, Rezervacije, Klijenti, Notifikacije, Izveštaji); promena statusa upisuje `booking_history`; `/api/admin/cms/config` vraća `410`. | Status uspešno promenjen, zabeležen u `booking_history`, bez CMS taba, CMS API `410`. |
| 12 | **XLSX izveštaji** | Izvoz izveštaja preuzima validan `.xlsx` fajl sa tačnim brojevima i kilometražom. | Fajl se otvara u Excel/LibreOffice bez upozorenja o oštećenju ili formula injection-u. |
| 13 | **Rate limiting i fail-closed** | Prekoračenje limita na `/api/quote` ili `/api/bookings` vraća `429`; upisi idu u `/rate_limits` sa HMAC hash ključem. | HTTP `429` + `Retry-After`; u `/rate_limits` nema sirovih IP/telefona. |
| 14 | **SR / EN / RU stranice** | `/`, `/en`, `/ru` otvaraju ispravne prevode, menjači jezika rade, cena i forma konzistentne. | HTTP `200`, tačan `<html lang>`, kompletan prevod sekcija i poslovne saradnje. |
| 15 | **Robots, sitemap i SEO (staging)** | `GET /robots.txt` -> `Disallow: /`; `GET /sitemap.xml` -> `404` + `X-Robots-Tag: noindex`; HTML sadrži `noindex, nofollow, noarchive` i nakon hidratacije. | Provereno preko `curl -I` i u DevTools DOM-u posle promene jezika. |
| 16 | **Mobilni prikaz, WhatsApp, Viber i Google Maps** | Provera na stvarnom telefonu (iOS/Android): nema horizontalnog scroll-a, mobilni meni radi, Maps Autocomplete + mapa rade, WhatsApp i Viber otvaraju popunjenu poruku. | Snimak/beleška uspešnog testa na fizičkom telefonu. |
| 17 | **Health check, logovi i oporavak** | `GET /api/health` i `/healthz` vraćaju `200` (`appEnv: "staging"`); Cloud Logging ne sadrži tajne ni sirovi PII; greška Routes API-ja fail-closed ne ruši server. | HTTP `200` + čist Cloud Logging pregled bez izuzetaka/curenja tajni. |
