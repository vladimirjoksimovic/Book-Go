# Book&Go — Vodič za aktivaciju Staging okruženja (`bookandgo-staging`) i Firestore Emulatora

Ovaj dokument je namenjen ovlašćenoj osobi / vlasniku sa pristupom Google Cloud Console-u i Firebase Console-u. Sve lokalne kodne, build, bezbednosne i integracione provere već su završene u Google AI Studio okruženju. Preostali koraci ispod zahtevaju autentičan GCP/Firebase nalog i (za Cloud Run) aktivan billing na staging projektu.

**STROGO PRAVILO:** Ovaj vodič odnosi se ISKLJUČIVO na staging projekat **`bookandgo-staging`** (`596570814601`). Produkcija (`bookandgo.rs`) se ne dira.

---

## 1. Ciljni Staging parametri (potvrđeni)

| Parametar | Tačna vrednost |
| --- | --- |
| Firebase / GCP Project ID | `bookandgo-staging` |
| Project Number | `596570814601` |
| Firestore Database ID | `(default)` |
| Firestore Region | `eur3` |
| Runtime Service Account | `bookandgo-staging-runtime@bookandgo-staging.iam.gserviceaccount.com` |
| Minimalne IAM uloge SA | `roles/datastore.user`, `roles/secretmanager.secretAccessor`, `roles/logging.logWriter` |
| Obavezni runtime mod | `APP_ENV=staging`, `NOTIFICATION_MODE=sandbox`, `ENABLE_GCP_METADATA_AUTH=true` |

---

## 2. Pokretanje Firebase Local Emulator Suite (`firestore.rules.test.ts`) — Lokalno i u CI (JDK 21)

U AI Studio kontejneru Java (JDK 21) nije instalirana (`java: not found`), pa Firestore Emulator ne može da se pokrene unutar kontejnera. Na računaru vlasnika ili u GitHub Actions CI okruženju (bez billing-a i bez troškova):

### Lokalno izvršavanje (macOS / Linux / Windows)
1. Instalirati **Java JDK 21** i proveriti verziju:
   ```bash
   java -version
   ```
2. Proveriti instalaciju Firebase CLI (`>= 15.x`) i sintaksu pravila (bez menjanja `firestore.rules`):
   ```bash
   firebase --version
   npx eslint firestore.rules
   ```
3. Pokrenuti lokalni Firestore emulator ručno (koristi postojeći `firebase.json` i `firestore.rules` u demo projektu bez cloud poziva):
   ```bash
   firebase emulators:start --only firestore --project demo-bookandgo-rules
   ```
4. Ili jednokratno (headless) izvršavanje komande uz automatsko gašenje emulatora (preporučeno za CI i skripte):
   ```bash
   firebase emulators:exec --only firestore --project demo-bookandgo-rules \
     "npx tsx scripts/test-firestore-security-rules.ts"
   ```
   *(Za puno izvršavanje svih 13 matrica iz `firestore.rules.test.ts` direktno nad emulatorom, u lokalnom dev okruženju opciono instalirati `@firebase/rules-unit-testing` bez menjanja `package.json` u repozitorijumu.)*

### CI izvršavanje (GitHub Actions primer — JDK 21 + Node 22, bez billing-a)
```yaml
- uses: actions/setup-node@v4
  with:
    node-version: '22'
- uses: actions/setup-java@v4
  with:
    distribution: 'temurin'
    java-version: '21'
- run: npm ci
- run: npm i -g firebase-tools
- run: npx eslint firestore.rules
- run: firebase emulators:exec --only firestore --project demo-bookandgo-rules "npx tsx scripts/test-firestore-security-rules.ts"
```

---

## 3. Ručni koraci u Firebase Console za `bookandgo-staging` (bez naplate)

1. **Firebase Authentication:**
   - Otvoriti projekat `bookandgo-staging` -> **Authentication** -> **Sign-in method**.
   - Uključiti **Google** provider.
   - U **Authentication -> Settings -> Authorized domains** dodati budući Cloud Run staging domen (npr. `bookandgo-staging-<hash>.europe-west1.run.app` ili `staging.bookandgo.rs`).
2. **Deploy Firestore pravila (uvek eksplicitni `--project bookandgo-staging`, nikad bez `--project`):**
   ```bash
   firebase login
   firebase deploy --only firestore:rules --project bookandgo-staging
   ```
3. **Web App konfiguracija (`VITE_FIREBASE_*`):**
   - U Firebase Console -> Project Settings -> Your apps (Web app za `bookandgo-staging`) preuzeti javne Web konfiguracione vrednosti za staging build:
     * `VITE_FIREBASE_API_KEY`
     * `VITE_FIREBASE_AUTH_DOMAIN` (`bookandgo-staging.firebaseapp.com`)
     * `VITE_FIREBASE_PROJECT_ID` (`bookandgo-staging`)
     * `VITE_FIREBASE_STORAGE_BUCKET` (`bookandgo-staging.firebasestorage.app`)
     * `VITE_FIREBASE_MESSAGING_SENDER_ID` (`596570814601`)
     * `VITE_FIREBASE_APP_ID`
     * `VITE_FIREBASE_DATABASE_ID` (`(default)`)
   - **Nikada** ne koristiti vrednosti iz `firebase-applet-config.json` (AI Studio sandbox je blokiran u staging build-u).

---

## 4. Secret Manager tajne i Google Maps / Routes API ključevi u `bookandgo-staging`

### 4.1. Secret Manager tajne (server-only, nikad u `VITE_*` ili frontend bundle-u)
Kreirati zasebne staging tajne u **Google Secret Manager-u** projekta `bookandgo-staging` (nikada ne deliti sa produkcijom, nikada ne upisivati u fajlove ili kod):

- `QUOTE_SIGNING_SECRET` — generisati sa `openssl rand -hex 32` (min. 32 karaktera)
- `QUEUE_ENCRYPTION_KEY` — zasebna vrednost (`openssl rand -hex 32`, različita od ostalih tajni)
- `RATE_LIMIT_HASH_SALT` — zasebna vrednost (`openssl rand -hex 32`, različita od ostalih tajni)
- `GOOGLE_MAPS_SERVER_API_KEY` — poseban serverski ključ ograničen **isključivo na Routes API**
- `TURNSTILE_SECRET_KEY` — opciono, samo ako se uključuje `REQUIRE_TURNSTILE=true` na staging-u

Dodeliti `bookandgo-staging-runtime@bookandgo-staging.iam.gserviceaccount.com` ulogu `roles/secretmanager.secretAccessor` nad ovim tajnama, `roles/datastore.user` i `roles/logging.logWriter` na projektu `bookandgo-staging`.

**Napomena o notifikacijama:** Na staging-u NE dodavati produkcione SMTP/Resend/WhatsApp/Viber ključeve i OBAVEZNO zadržati `NOTIFICATION_MODE=sandbox` (kod odbija pokretanje sa `NOTIFICATION_MODE=live` kada je `APP_ENV=staging`).

### 4.2. Google Maps / Routes API — razdvajanje i ograničenja dva ključa (zahteva billing na GCP projektu)
1. **Javni klijentski ključ (`VITE_GOOGLE_MAPS_API_KEY` — ugrađuje se u browser bundle):**
   - **Application restriction:** *Websites (HTTP referrers)* -> ograničiti isključivo na staging domene (npr. `https://bookandgo-staging-*.run.app/*`, `https://staging.bookandgo.rs/*`; nikada bez ograničenja i bez produkcionog `bookandgo.rs` na staging ključu).
   - **API restrictions:** dozvoliti **samo**:
     * `Maps JavaScript API`
     * `Places API (New)`
     * `Routes API`
2. **Serverski ključ (`GOOGLE_MAPS_SERVER_API_KEY` — čuva se u Secret Manager-u):**
   - **Nikada** ne sme biti identičan `VITE_GOOGLE_MAPS_API_KEY` (`server/runtimeConfig.ts` fail-fast blokira deljeni ključ u produkciji).
   - **API restrictions:** ograničiti **isključivo na `Routes API`** (`https://routes.googleapis.com/directions/v2:computeRoutes`).
   - **Application restriction:** bez HTTP referrer ograničenja (jer pozive šalje Node.js server iz Cloud Run-a); po potrebi ograničiti po Cloud NAT izlaznoj IP adresi.

---

## 5. Cloud Run Staging Build & Deploy (zahteva aktivan billing na GCP projektu `bookandgo-staging`)

Nakon što ovlašćena osoba aktivira billing za `bookandgo-staging` i uključi potrebne API-je (`run.googleapis.com`, `artifactregistry.googleapis.com`, `cloudbuild.googleapis.com`, `secretmanager.googleapis.com`, `routes.googleapis.com`, `maps-backend.googleapis.com`, `places.googleapis.com`):

1. **Build Docker image-a (sa eksplicitnim `APP_ENV=staging` i staging `VITE_FIREBASE_*`):**
   ```bash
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
     -t europe-west1-docker.pkg.dev/bookandgo-staging/bookandgo/web:11m-staging .
   ```
2. **Deploy na Cloud Run (isključivo `bookandgo-staging`, `NOTIFICATION_MODE=sandbox`, bez `bookandgo.rs`):**
   ```bash
   gcloud run deploy bookandgo-staging \
     --project=bookandgo-staging \
     --region=europe-west1 \
     --image=europe-west1-docker.pkg.dev/bookandgo-staging/bookandgo/web:11m-staging \
     --service-account=bookandgo-staging-runtime@bookandgo-staging.iam.gserviceaccount.com \
     --allow-unauthenticated \
     --set-env-vars="APP_ENV=staging,NOTIFICATION_MODE=sandbox,ENABLE_GCP_METADATA_AUTH=true,FIREBASE_PROJECT_ID=bookandgo-staging,FIREBASE_PROJECT_NUMBER=596570814601,FIREBASE_DATABASE_ID=(default),OWNER_ADMIN_EMAIL=vladimirjoksimovic986@gmail.com,APP_URL=<STAGING_RUN_URL>,ALLOWED_ORIGINS=<STAGING_RUN_URL>,REQUIRE_SERVER_ROUTE_VERIFICATION=true,REQUIRE_TURNSTILE=false,REQUIRE_FIREBASE_APP_CHECK=false" \
     --set-secrets="QUOTE_SIGNING_SECRET=QUOTE_SIGNING_SECRET:latest,QUEUE_ENCRYPTION_KEY=QUEUE_ENCRYPTION_KEY:latest,RATE_LIMIT_HASH_SALT=RATE_LIMIT_HASH_SALT:latest,GOOGLE_MAPS_SERVER_API_KEY=GOOGLE_MAPS_SERVER_API_KEY:latest"
   ```
   *(Napomena: `PUBLIC_SITE_URL` ostaviti prazno na staging-u; `server/runtimeConfig.ts` u `APP_ENV=staging` blokira `bookandgo.rs` u `PUBLIC_SITE_URL`, `APP_URL` i `ALLOWED_ORIGINS`, a `server/seoService.ts` + `src/App.tsx` forsiraju `noindex, nofollow, noarchive` i `Disallow: /`.)*

---

## 6. Obavezna Live Staging Smoke lista (nakon Cloud Run deploy-a)

- [ ] `GET <STAGING_URL>/api/health` -> HTTP 200, `appEnv: "staging"`
- [ ] `GET <STAGING_URL>/robots.txt` -> `Disallow: /`, zaglavlje `X-Robots-Tag: noindex, nofollow` i HTML `<meta name="robots" content="noindex, nofollow, noarchive">` (očuvano i posle hidratacije / promene jezika)
- [ ] Kalkulator cena (aktivni cenovnik 25 / 28 / 32 km + 75 RSD/km preko 32 km i do 3 dodatne stanice po +300 RSD) na SR, EN i RU
- [ ] Kreiranje test rezervacije -> upis u `bookandgo-staging/(default)` sa `NOTIFICATION_MODE=sandbox` (0 stvarnih poruka klijentima)
- [ ] Direktan anonimni REST `POST` na `/bookings` -> `403 PERMISSION_DENIED`
- [ ] Admin Google Sign-In (`vladimirjoksimovic986@gmail.com`) -> 5 operativnih tabova (Pregled, Rezervacije, Klijenti, Notifikacije, Izveštaji), tačna granična kilometraža, Excel (XLSX) izvoz, direktan WhatsApp/Viber odgovor klijentu
- [ ] Provera isključenog CMS-a: `GET /api/admin/cms` vraća `410 Gone` (`cmsDisabled: true`) i u Admin panelu nema CMS taba
- [ ] WhatsApp i Viber dugmad/linkovi otvaraju tačne unapred popunjene poruke na desktop i mobilnom uređaju
