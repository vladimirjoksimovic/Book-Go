# Book&Go — Jedinstveni Release Proces i Upravljanje Verzijama

Ovaj dokument definiše standardni, ponovljivi i bezbedni postupak za razvoj, proveru, arhiviranje, staging testiranje, objavljivanje na `https://bookandgo.rs` i eventualni povratak na prethodnu stabilnu verziju (rollback).

**Osnovno pravilo:** **Google AI Studio** ostaje glavno i jedinstveno mesto za sve buduće izmene izvornog koda sajta. Produkcija (`bookandgo.rs`) i staging (`bookandgo-staging`) nikada se ne menjaju direktno "na slepo" niti automatski iz AI Studio sandbox-a.

---

## Stvarne mogućnosti okruženja (bez pretpostavki)

| Sposobnost | Google AI Studio okruženje | Računar vlasnika + Google Cloud / Firebase / Loopia |
| --- | --- | --- |
| Izmene koda, UI, backend, CMS, testovi | **DA (glavno mesto rada)** | Koristi se samo za čuvanje/deploy odobrene verzije |
| TypeScript, ESLint, Vite build, esbuild server build, 23 automatizovane test skripte (28 Release Gate provera) | **DA (potvrđeno lokalno)** | **DA** |
| Kreiranje verifikovane ZIP rezervne kopije + SHA-256 manifesta | **DA (`data/backups/`)** | **DA (obavezno preuzeti kopiju van kontejnera)** |
| Trajna Git istorija u kontejneru | **NE GARANTUJE SE** (nema `.git`; AI Studio snapshot može resetovati kontejner) | **DA (AI Studio Export -> GitHub / lokalni ZIP)** |
| Firebase Emulator Suite (JDK 25) i Cloudflare `workerd` (Test A–E) | **NIJE POKRENUT LOKALNO** (nema JDK / CPU SIGILL u sandbox-u) | **DA** (automatizovano u GitHub Actions `.github/workflows/bookandgo-cloudflare-11p.yml` + lokalno) |
| `firebase deploy --only firestore:rules` | **ZABRANJENO / NE RADI SE IZ AI STUDIJA** | **DA (ručno uz eksplicitni `--project`)** |
| Cloud Run deploy (`staging` i `production`) | **NEMA `gcloud` / NEMA DIREKTNOG DEPLOY-A** | **DA (ručno nakon odobrenja i podešavanja tajni)** |
| DNS / domen `bookandgo.rs` | **NEMA AUTOMATSKE VEZE SA DOMENOM** | **DA (Google Cloud Custom Domains + Loopia DNS)** |

---

## 8 obaveznih faza svakog izdanja (Release Lifecycle)

### Faza 1 — Sve izmene u Google AI Studio projektu
1. Sve izmene koda, prevoda, CMS-a ili konfiguracije rade se u Google AI Studio projektu.
2. Nikada ne menjati:
   - aktivne cene i granice zona (`25 / 28 / 32 km`, `+75 RSD/km`, `+300 RSD/stanica`, max 3) bez izričitog zahteva;
   - `firestore.rules` ili `firebase.json` bez posebnog bezbednosnog zadatka;
   - `src/data/zones.ts` ili `src/data/translations.ts` bez provere integriteta.
3. Nikada ne kreirati `.firebaserc` sa podrazumevanim projektom i nikada ne upisivati tajne ključeve u kod ili `VITE_*` za serverske tajne.

### Faza 2 — Pokretanje objedinjene verifikacije (Release Gate)
Pokrenuti jedinstvenu proveru kandidata za objavljivanje:
```bash
npx tsx scripts/verify-release-candidate.ts
```
Skripta fail-closed proverava:
- TypeScript proveru (`npm run lint` -> `tsc --noEmit`);
- ESLint za Firestore pravila (`npx eslint firestore.rules`);
- Frontend i server build (`npm run build:all` — Vite + esbuild);
- Integritet ključnih fajlova nakon build-a (`src/data/zones.ts` verifikovani referentni SHA-256, `src/data/translations.ts` kanonski SHA-256 + allowlist porekla, `firestore.rules`, `firebase.json`);
- Higijenu repozitorijuma (odsustvo `.firebaserc`, lokalnih `.env` tajni, privatnih ključeva i zaostalog `server.js`);
- Sve automatizovane test skripte (`scripts/test-*.ts`, trenutno 23 skripte) — uključujući kalkulator, CMS 11B/11C/11D/11K, server-authoritative cene, `pricingVersion`, quote tokene, autentifikaciju, Firestore pravila, WhatsApp/Viber poruke, SR/EN/RU prevode, 11F.1/11F.2/11I/11L, 11O Cloudflare Workers i 11P Worker izolaciju.

**Evidencija referentnog integriteta (`src/data/zones.ts`):**
- **Aktivni referentni SHA-256 (odobren od vlasnika):** `f4d941a374c21fe172e4965b27f40ec7935a3b9c7c9754a4893b74fe6d40fb4d`
- **Prethodni istorijski Task 11K SHA-256:** `aa03c22e67c5169fa7eb99c89a974de6992ccd74d11308bd8abdd8112b561960`
- **Razlog promene referentnog otiska:** Nakon brisanja `src/data/zones.ts` u prethodnoj sesiji i gubitka lokalnih 11O/11P backup ZIP arhiva pri resetu AI Studio kontejnera, fajl je rekonstruisan iz sačuvanog `dist-server/server.mjs` uz 100% očuvanu i testovima dokazanu Task 11K cenovnu logiku (`0–25 km = 2.500 RSD`, `>25–28 km = 2.800 RSD`, `>28–32 km = 3.300 RSD`, `>32 km = 3.500 RSD + 75 RSD / započeti km`, dodatno stajanje `+300 RSD` maks. 3, kurs `116 RSD/EUR`). Raw file SHA-256 se razlikuje isključivo zbog formatiranja/tipova/komentara rekonstruisanog `.ts` izvora; `src/data/translations.ts` je vraćen bajt-za-bajt identično originalnom 11K otisku (`d25ebe744b901a300d0ff688f1353b163f3f3eba3afa869c53f6c71ad1274cee`).

**Pravilo:** Ako ijedna provera padne, kandidat NE MOŽE dalje.

### Faza 3 — Kreiranje verifikovane ZIP rezervne kopije i čuvanje van AI Studija
Nakon što sve provere prođu, kreirati označenu rezervnu kopiju sa datumom i oznakom zadatka/verzije:
```bash
npx tsx scripts/create-release-backup.ts --label <oznaka-npr-11h-rc1>
```
Skripta:
- Proverava integritet ključnih fajlova pre pakovanja;
- Kreira `data/backups/bookandgo-src-YYYYMMDD-<oznaka>.zip` (isključuje `.env*` osim `.env.example`, `firebase-applet-config.json`, `.firebaserc`, `*.pem`, `*.key`, `*service-account*.json`, `node_modules/`, `dist/`, `dist-server/`, `data/`, `.aistudio/`, `.gmp_cache/`, `.git/`);
- Otvara i testira CRC integritet arhive (`zipfile.testzip()`), proverava da se SHA-256 ključnih fajlova unutar ZIP-a poklapa bajt-za-bajt sa diskom i da nijedna tajna nije procurila;
- Upisuje prateći manifest `data/backups/bookandgo-src-YYYYMMDD-<oznaka>.manifest.json` sa kompletnim SHA-256 otiscima.

**OBAVEZAN KORAK VLASNIKA (čuvanje van AI Studio kontejnera):**
1. U Google AI Studio interfejsu kliknuti **Download / Export project** (ili povezati/sinhronizovati privatni **GitHub** repozitorijum kroz AI Studio GitHub integraciju) i sačuvati arhivu lokalno na računaru / u cloud folderu sa datumom i oznakom (npr. `bookandgo-20261226-11h`).
2. Sačuvati i SHA-256 vrednost iz manifesta kako bi se integritet arhive uvek mogao naknadno proveriti (`sha256sum <fajl>.zip`).

### Faza 4 — Priprema kandidata za objavljivanje (Release Candidate Checklist)
Pre prelaska na staging potvrditi:
- [ ] `verify-release-candidate.ts` prošao 100% (0 FAIL);
- [ ] Kreirana verifikovana ZIP arhiva + van-kontejnerska kopija (Download / GitHub);
- [ ] `firebase.json` sadrži samo `firestore.rules`, a `.firebaserc` ne postoji;
- [ ] Pripremljeni su target `VITE_FIREBASE_*` parametri za ciljano okruženje (odvojeno za Staging i za Production);
- [ ] Pripremljene su tajne u **Google Secret Manager-u** ciljanog GCP projekta (detalji u `docs/CLOUD_RUN_DEPLOYMENT.md`).

### Faza 5 — Provera u Staging okruženju (`bookandgo-staging`)
Ciljni projekat: **`bookandgo-staging`** (Project Number: `596570814601`, Firestore baza: `(default)` u regionu `eur3`, Runtime SA: `bookandgo-staging-runtime@bookandgo-staging.iam.gserviceaccount.com`, IAM uloga: `roles/datastore.user`).

Ručni koraci koje vlasnik izvršava na svom računaru (tek kada je spreman za staging):
1. **Deploy Firestore pravila isključivo na staging (uvek eksplicitni `--project`):**
   ```bash
   firebase login
   firebase deploy --only firestore:rules --project bookandgo-staging
   ```
2. **Provera Firebase Authentication na `bookandgo-staging`:**
   - Uključen Google Sign-In provider;
   - Dodat staging Cloud Run domen u *Authorized domains*.
3. **Build & deploy staging Docker image-a na Cloud Run (`APP_ENV=staging`, `NOTIFICATION_MODE=sandbox`, `ENABLE_GCP_METADATA_AUTH=true`):**
   - Docker build dobija isključivo staging `VITE_FIREBASE_*` i `APP_ENV=staging` (Dockerfile fail-fast odbija build ako nešto nedostaje ili ako je sandbox projekat).
   - Cloud Run servis koristi `bookandgo-staging-runtime@bookandgo-staging.iam.gserviceaccount.com` i čita serverske tajne iz Secret Manager-a preko `--set-secrets`.
4. **Obavezni Staging Smoke Testovi (pre odobrenja produkcije):**
   - `/api/health` i `/healthz` vraćaju HTTP 200;
   - `robots.txt` vraća `Disallow: /` i HTML sadrži `noindex, nofollow`;
   - Kalkulator računa tačne cene za Zonu 1 / 2 / 3 / 4+ i dodatne stanice;
   - Kreiranje test rezervacije prolazi kroz `/api/bookings` i čuva se u Firestore `(default)` bazi (sa `NOTIFICATION_MODE=sandbox`, bez slanja stvarnih poruka klijentima);
   - Direktan anonimni REST upis na `/bookings` vraća `403 PERMISSION_DENIED`;
   - Admin panel Google Sign-In (`vladimirjoksimovic986@gmail.com`) čita rezervacije, menja status, beleži `booking_history`;
   - `/api/admin/cms` vraća `410 Gone` (`cmsDisabled: true`) i u Admin panelu nema CMS taba (sve izmene se rade isključivo kroz Google AI Studio).

### Faza 6 — Izričita saglasnost vlasnika pre objave na `bookandgo.rs`
- **GO / NO-GO kapija:** Objava na produkciju (`bookandgo.rs`) NE POKREĆE SE dok vlasnik eksplicitno ne potvrdi da su svi staging testovi uspešno prošli i da odobrava tačnu verziju kandidata (identifikovanu po oznaci i SHA-256 otisku).

### Faza 7 — Objavljivanje na `bookandgo.rs` i Post-Deploy Provera
Tek nakon izričite saglasnosti vlasnika, na zasebnom produkcionom GCP/Firebase projektu (`APP_ENV=production`, `PUBLIC_SITE_URL=https://bookandgo.rs`, `NOTIFICATION_MODE=live`):
1. Deploy Firestore pravila sa eksplicitnim produkcionim project ID-jem:
   ```bash
   firebase deploy --only firestore:rules --project <PRODUCTION_FIREBASE_PROJECT_ID>
   ```
2. Build i deploy produkcione Cloud Run revizije sa produkcionim `VITE_FIREBASE_*` vrednostima i produkcionim Secret Manager tajnama (sačuvati naziv prethodne stabilne Cloud Run revizije pre prebacivanja saobraćaja).
3. **Obavezna post-deploy provera na stvarnom sajtu (`https://bookandgo.rs`):**
   - `http://bookandgo.rs` i `https://www.bookandgo.rs` vraćaju `301` ka `https://bookandgo.rs`;
   - `robots.txt` i `sitemap.xml` pokazuju kanonski `https://bookandgo.rs`;
   - Kalkulator cena za sve zone (25 / 28 / 32 / 32+ km) i dodatne stanice radi tačno na SR, EN i RU;
   - Test rezervacija se čuva u produkcionoj bazi, vraća potvrdu sa šifrom zahteva i pokreće stvarne notifikacije;
   - WhatsApp i Viber dugmad/linkovi otvaraju tačne, kompletno popunjene poruke;
   - Admin panel Google Sign-In i pregled rezervacija rade normalno;
   - Anonimni REST pristup `/bookings` vraća `403 PERMISSION_DENIED`.

### Faza 8 — Povratak na prethodnu stabilnu verziju (Rollback)
U slučaju bilo kakvog problema nakon objave, povratak je moguć na tri nezavisna nivoa bez gubitka podataka:
1. **Aplikacioni rollback (najbrže, < 1 minut — Cloud Run revizija):**
   ```bash
   gcloud run services update-traffic <CLOUD_RUN_SERVICE> \
     --project <PRODUCTION_FIREBASE_PROJECT_ID> \
     --region <REGION> \
     --to-revisions <PRETHODNA_STABILNA_REVIZIJA>=100
   ```
2. **Rollback izvornog koda / Firestore pravila:**
   - CMS je trajno isključen (`410 Gone`), pa se svaki povratak konfiguracije ili koda vrši preko prethodne Cloud Run revizije ili raspakivanjem verifikovane ZIP arhive (`bookandgo-src-YYYYMMDD-<prethodna-oznaka>.zip`) / Git tag-a, provere SHA-256 prema manifestu i (po potrebi) `firebase deploy --only firestore:rules --project <TARGET_PROJECT_ID>`.
