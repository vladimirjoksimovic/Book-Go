export type Lang = 'sr' | 'en' | 'ru';

export interface FaqItem {
  q: string;
  a: string;
}

export interface TranslationDict {
  airportLocked: string;
  arrivalsImgAlt: string;
  badgePop: string;
  bookingRefLabel: string;
  calcBtn: string;
  calcSub: string;
  calcTitle: string;
  calculatingBtn: string;
  cashOnlyNote: string;
  childSeat: string;
  clickZoneHint: string;
  confirmChannelNote: string;
  confirmNextHeading: string;
  confirmNotifWarnDesc: string;
  confirmNotifWarnTitle: string;
  confirmSummaryDateTime: string;
  confirmSummaryPrice: string;
  confirmSummaryRoute: string;
  confirmTitle: string;
  contactStepTitle: string;
  corpBenefits: string[];
  corpCtaBtn: string;
  corpCtaText: string;
  corpCtaTitle: string;
  corpDesc1: string;
  corpDesc2: string;
  corpImgAlt: string;
  corpKicker: string;
  corpTitle: string;
  corpWaMsg: string;
  ctaBtn: string;
  ctaCopy: string;
  ctaTitle: string;
  dirFromAirport: string;
  dirToAirport: string;
  disclaimer: string;
  durationLabel: string;
  errAutocompleteUnavailable: string;
  errEmailInvalid: string;
  errExtraStopMissing: string;
  errFillStep1: string;
  errFillStep2: string;
  errPhoneInvalid: string;
  errPickAddress: string;
  errRouteNotFound: string;
  errSubmitFailed: string;
  extraAddressPlaceholder: string;
  extraStopsExplain: string;
  extraToggleClose: string;
  extraToggleOpen: string;
  eyebrow: string;
  f1p: string;
  f1t: string;
  f2p: string;
  f2t: string;
  f3p: string;
  f3t: string;
  f4p: string;
  f4t: string;
  f5p: string;
  f5t: string;
  fallbackCallBtn: string;
  fallbackWaBtn: string;
  faqIntro: string;
  faqKicker: string;
  faqTitle: string;
  faqs: FaqItem[];
  footAvail: string;
  footBrand: string;
  footContact: string;
  footLinks: string;
  footSocial: string;
  footSub: string;
  heroBtnBook: string;
  heroCopy: string;
  heroImgAlt: string;
  heroTitleEm: string;
  heroTitleStart: string;
  hp1: string;
  hp2: string;
  hp3: string;
  inc1: string;
  inc2: string;
  inc3: string;
  inc4: string;
  kmLabel: string;
  lblBags: string;
  lblDate: string;
  lblDropoff: string;
  lblEmail: string;
  lblExtraStops: string;
  lblFirstName: string;
  lblFlight: string;
  lblLastName: string;
  lblNotes: string;
  lblPassengers: string;
  lblPhone: string;
  lblPickup: string;
  lblTime: string;
  moveStopDown: string;
  moveStopUp: string;
  navBooking: string;
  navCta: string;
  navFaq: string;
  navHow: string;
  navPrices: string;
  navReviews: string;
  newBookingBtn: string;
  next1Desc: string;
  next1Title: string;
  next2Desc: string;
  next2Title: string;
  next3Desc: string;
  next3Title: string;
  noAddressResults: string;
  ogImageAlt: string;
  oneWayLabel: string;
  pExtraKm: string;
  pOneWay: string;
  pageDesc: string;
  pageTitle: string;
  phAddress: string;
  phEmail: string;
  phFirstName: string;
  phFlight: string;
  phLastName: string;
  phNotes: string;
  phPhone: string;
  pickupIntro: string;
  pickupKicker: string;
  pickupTitle: string;
  pk1p: string;
  pk1t: string;
  pk2p: string;
  pk2t: string;
  pk3p: string;
  pk3t: string;
  pk4p: string;
  pk4t: string;
  pk5p: string;
  pk5t: string;
  priceIntro: string;
  priceKicker: string;
  priceTitle: string;
  quickWaMsg: string;
  quoteBasePriceLabel: string;
  quoteDropoffLabel: string;
  quoteExtraKmLabel: string;
  quoteExtraStopsLabel: string;
  quoteFinalPriceLabel: string;
  quotePickupLabel: string;
  quoteStopsSurchargeLabel: string;
  removeStop: string;
  resultHeading: string;
  revBtn: string;
  revIntro: string;
  revKicker: string;
  revTitle: string;
  rights: string;
  s1p: string;
  s1t: string;
  s2p: string;
  s2t: string;
  s3p: string;
  s3t: string;
  sedanImgAlt: string;
  stepsIntro: string;
  stepsKicker: string;
  stepsTitle: string;
  stop0: string;
  stop1: string;
  stop2: string;
  stop3: string;
  submittingBtn: string;
  swapTitle: string;
  topCallCenter24: string;
  topCity: string;
  topRides24: string;
  trustRating: string;
  trustReviewsLabel: string;
  vb1: string;
  vb2: string;
  vb3: string;
  vehCopy: string;
  vehKicker: string;
  vehTitle: string;
  viberAltHint: string;
  viberSecondaryBtn: string;
  waPrimaryBtn: string;
  whyIntro: string;
  whyKicker: string;
  whyTitle: string;
  z1Label: string;
  z1Title: string;
  z2Label: string;
  z2Title: string;
  z3Label: string;
  z3Title: string;
  z4Label: string;
  z4Title: string;
  zoneBadgePrefix: string;
  zoneExplainZ1: string;
  zoneExplainZ2: string;
  zoneExplainZ3: string;
  zoneExplainZ4: string;
}

export const PHONE_E164 = "381614068182";
export const PHONE_DISPLAY = "+381 61 406 8182";
export const EMAIL_ADDRESS = "bookandgoservicenow@gmail.com";
export const FACEBOOK_URL = "https://www.facebook.com/profile.php?id=61582466402301";
export const INSTAGRAM_URL = "https://www.instagram.com/aerodromtransferibeograd?bqrl=aG1ua2o3NXR1ZXo4";
export const GOOGLE_REVIEWS_URL = "https://share.google/A9c8PlfxRLxGcYTO7";

export const TRANSLATIONS: Record<Lang, TranslationDict> = {
  "sr": {
    "airportLocked": "Aerodrom Nikola Tesla — Terminal 2 (Odlasci)",
    "arrivalsImgAlt": "Doček putnika na aerodromu Nikola Tesla Beograd — Book&Go transfer",
    "badgePop": "Najčešće",
    "bookingRefLabel": "Šifra zahteva",
    "calcBtn": "Izračunaj cenu",
    "calcSub": "Putničko vozilo · do 4 putnika",
    "calcTitle": "Rezervacija transfera",
    "calculatingBtn": "Određujem zonu i cenu...",
    "cashOnlyNote": "Plaćanje po završetku vožnje: gotovina, IPS QR ili eFaktura (SEF).",
    "childSeat": "Potrebno dečije sedište (besplatno)",
    "clickZoneHint": "Izračunaj tačnu cenu",
    "confirmChannelNote": "Izabrani kanal za potvrdu:",
    "confirmNextHeading": "Šta dalje?",
    "confirmNotifWarnDesc": "Vaš zahtev #{ref} je sačuvan u sistemu, ali automatsko obaveštenje trenutno kasni. Za trenutnu potvrdu pošaljite nam poruku jednim klikom ili nas pozovite.",
    "confirmNotifWarnTitle": "Zahtev je sačuvan — potvrdite porukom",
    "confirmSummaryDateTime": "Termin",
    "confirmSummaryPrice": "Cena transfera",
    "confirmSummaryRoute": "Relacija",
    "confirmTitle": "Zahtev za rezervaciju je uspešno poslat",
    "contactStepTitle": "Unesite podatke i završite rezervaciju",
    "corpBenefits": [
      "Transferi za zaposlene, menadžment i poslovne goste",
      "Doček na aerodromu uz praćenje leta i tablu dobrodošlice",
      "Mesečno fakturisanje i bezgotovinsko plaćanje preko računa",
      "Ugovorne i fiksne korporativne cene bez skrivenih troškova",
      "Prioritetno zakazivanje i pouzdan partner za redovne letove",
      "Brza direktna komunikacija i podrška 24/7 preko WhatsApp-a i Vibera"
    ],
    "corpCtaBtn": "Zatražite poslovnu ponudu",
    "corpCtaText": "Pišite nam direktno na WhatsApp i pripremićemo prilagođene uslove za vašu kompaniju, hotel ili agenciju.",
    "corpCtaTitle": "Pokrenimo poslovnu saradnju",
    "corpDesc1": "Book&Go pruža pouzdan aerodromski prevoz za firme, hotele, turističke agencije i organizatore događaja u Beogradu, uz tačnost, uredna vozila i profesionalne vozače.",
    "corpDesc2": "Obezbeđujemo fiksne ugovorne cene po zonama, jednostavno zakazivanje za više putnika ili redovne letove i pregledno mesečno fakturisanje preko računa.",
    "corpImgAlt": "Poslovni aerodromski transfer Beograd — Book&Go saradnja za firme",
    "corpKicker": "Poslovna saradnja",
    "corpTitle": "Korporativni aerodromski transferi za firme i partnere",
    "corpWaMsg": "Zdravo Book&Go, zainteresovani smo za poslovnu saradnju i korporativne aerodromske transfere u Beogradu. Molimo za više informacija o uslovima.",
    "ctaBtn": "Izračunaj cenu",
    "ctaCopy": "Unesite adresu, izaberite WhatsApp ili Viber potvrdu i platite po završetku vožnje — gotovinom, IPS QR kodom ili preko eFakture (SEF).",
    "ctaTitle": "Spremni za polazak? Proverite svoju zonu i fiksnu cenu.",
    "dirFromAirport": "Od aerodroma",
    "dirToAirport": "Do aerodroma",
    "disclaimer": "Cena je fiksna i plaća se po završetku vožnje (gotovina, IPS QR ili eFaktura / SEF).",
    "durationLabel": "Procenjeno vreme",
    "errAutocompleteUnavailable": "Predlozi adresa trenutno nisu dostupni. Pokušajte ponovo za trenutak.",
    "errEmailInvalid": "Unesite ispravnu e-mail adresu (npr. ime@primer.com) ili ostavite polje prazno.",
    "errExtraStopMissing": "Unesite i izaberite validnu adresu za dodatno stajanje #{n}.",
    "errFillStep1": "Molimo unesite adresu, datum i vreme vožnje.",
    "errFillStep2": "Molimo unesite ime, prezime i broj telefona za potvrdu.",
    "errPhoneInvalid": "Unesite ispravan broj telefona (najmanje 7 cifara).",
    "errPickAddress": "Nismo uspeli da pronađemo adresu. Upišite tačnu ulicu i grad (npr. Beograd).",
    "errRouteNotFound": "Nije moguće izračunati rutu za unetu adresu. Izaberite precizniju adresu iz liste i pokušajte ponovo.",
    "errSubmitFailed": "Slanje zahteva nije uspelo. Vaši podaci su sačuvani — pokušajte ponovo ili nas kontaktirajte telefonom.",
    "extraAddressPlaceholder": "Adresa dodatnog stajanja #",
    "extraStopsExplain": "U cenu je uključeno {count} dodatno stajanje (+{rsd} RSD), a sva stajanja su uračunata u ukupnu kilometražu rute.",
    "extraToggleClose": "Sakrij opcione stavke",
    "extraToggleOpen": "Opciono: dodatna adresa (+300 RSD), dečije sedište",
    "eyebrow": "Beograd · Aerodrom Nikola Tesla · 0–24",
    "f1p": "Preuzimanje na adresi koju navedete i vožnja direktno do željene destinacije.",
    "f1t": "Od vrata do vrata",
    "f2p": "Transferi su dostupni tokom celog dana i noći, uz prethodni dogovor i potvrdu termina.",
    "f2t": "Dostupnost 0–24",
    "f3p": "Cenovnik po zonama i kilometraži je unapred poznat. Dodatna stajanja su prikazana odvojeno.",
    "f3t": "Jasna cena",
    "f4p": "Dečije sedište možete zatražiti u obrascu, bez dodatne naknade.",
    "f4t": "Porodična putovanja",
    "f5p": "Pošaljite podatke putem WhatsApp-a ili Vibera i dobićete direktnu potvrdu.",
    "f5t": "Jednostavna rezervacija",
    "fallbackCallBtn": "Pozovite odmah",
    "fallbackWaBtn": "Pošaljite zahtev na WhatsApp",
    "faqIntro": "Odgovori na najvažnije nedoumice pre rezervacije.",
    "faqKicker": "Korisne informacije",
    "faqTitle": "Česta pitanja",
    "faqs": [
      {
        "q": "Koliko ranije treba rezervisati vozilo?",
        "a": "Poželjno je da vozilo rezervišete najmanje jedan dan unapred kako bismo sigurno obezbedili željeni termin. Ukoliko vam je prevoz potreban u kraćem roku, kontaktirajte nas odmah porukom putem WhatsApp-a ili Vibera radi provere trenutne raspoloživosti vozila."
      },
      {
        "q": "Kako funkcionišu zone i fiksne cene?",
        "a": "Na osnovu vaše adrese određujemo kojoj zoni pripada do Terminala 2 aerodroma Nikola Tesla: Zona 1 (do 25 km) je 2.500 RSD, Zona 2 (25–28 km) 2.800 RSD, Zona 3 (28–32 km) 3.300 RSD, a Zona 4+ (preko 32 km) ima osnovicu 3.500 RSD + 75 RSD po započetom km."
      },
      {
        "q": "Šta se dešava nakon što kliknem na WhatsApp ili Viber zakazivanje?",
        "a": "Vaša prijava je završena odmah na sajtu. Potvrdu sa svim detaljima rezervacije šaljemo vam na izabranu aplikaciju (WhatsApp ili Viber) do sat vremena, a 30–45 min pre polaska javljamo se za završnu potvrdu."
      },
      {
        "q": "Kako se plaća transfer?",
        "a": "Plaćanje se vrši po završetku vožnje — gotovinom, IPS QR kodom, kao i preko računa (eFaktura / SEF) za pravna lica. Cena je fiksna i nema plaćanja unapred."
      },
      {
        "q": "Koliko košta dodatna adresa usput?",
        "a": "Svaka dodatna adresa (stajanje) na ruti doplaćuje se po 300 RSD."
      },
      {
        "q": "Da li raspolažete kombi vozilima za veće grupe?",
        "a": "Ne, raspolažemo isključivo putničkim vozilima kapaciteta do 4 putnika. Za veće grupe to rešavamo slanjem više automobila, što je u praksi i jeftinije nego iznajmljivanje kombija."
      },
      {
        "q": "Da li se prtljag ili dečije sedište doplaćuju?",
        "a": "Standardni prtljag i dečije sedište su potpuno besplatni."
      }
    ],
    "footAvail": "Dostupnost 0–24 uz prethodni dogovor",
    "footBrand": "Privatni aerodromski transferi putničkim vozilima u Beogradu. Fiksne cene po zonama, od vrata do vrata.",
    "footContact": "Kontakt i rezervacije",
    "footLinks": "Brzi linkovi",
    "footSocial": "Pratite nas i recenzije",
    "footSub": "Aerodromski transferi Beograd",
    "heroBtnBook": "Izračunaj cenu",
    "heroCopy": "Privatni transfer putničkim vozilom do i od Terminala 2 aerodroma Nikola Tesla. Jasne fiksne cene po zonama, bez plaćanja unapred — plaćanje po završetku vožnje gotovinom, IPS QR kodom ili preko eFakture (SEF).",
    "heroImgAlt": "Book&Go privatni aerodromski transfer Beograd — aerodrom Nikola Tesla",
    "heroTitleEm": "aerodroma Beograd",
    "heroTitleStart": "Prevoz do/od ",
    "hp1": "Fiksne cene po zonama",
    "hp2": "Dostupnost 24/7",
    "hp3": "Gotovina, IPS QR i SEF",
    "inc1": "Standardni prtljag besplatno",
    "inc2": "Dečije sedište bez doplate",
    "inc3": "Dodatna adresa usput: +300 RSD",
    "inc4": "Plaćanje na kraju vožnje: gotovina, IPS QR, SEF",
    "kmLabel": "Ruta do Terminala 2",
    "lblBags": "Komada prtljaga",
    "lblDate": "Datum",
    "lblDropoff": "Odredišna adresa",
    "lblEmail": "E-mail (opciono, za potvrdu)",
    "lblExtraStops": "Dodatne adrese usput (+300 RSD po adresi)",
    "lblFirstName": "Ime",
    "lblFlight": "Broj leta (opciono)",
    "lblLastName": "Prezime",
    "lblNotes": "Napomena za vozača (opciono)",
    "lblPassengers": "Broj putnika (maks. 4)",
    "lblPhone": "Broj telefona",
    "lblPickup": "Polazna adresa",
    "lblTime": "Vreme",
    "moveStopDown": "Pomeri stajanje nadole",
    "moveStopUp": "Pomeri stajanje nagore",
    "navBooking": "Rezervacija",
    "navCta": "Izračunaj cenu",
    "navFaq": "Pitanja",
    "navHow": "Kako radi",
    "navPrices": "Cenovnik",
    "navReviews": "Recenzije",
    "newBookingBtn": "↺ Nova rezervacija",
    "next1Desc": "Na vaš {channel} broj ({phone}) stiže poruka sa svim detaljima rezervacije (zona, ruta, fiksna cena i vreme polaska).",
    "next1Title": "Očekujte potvrdu porukom do sat vremena",
    "next2Desc": "Javićemo vam se 30 do 45 minuta pre zakazane rezervacije da nam još jednom potvrdite polazak.",
    "next2Title": "Završna potvrda 30 do 45 min pre vožnje",
    "next3Desc": "Cena od {price} RSD je fiksna — plaćate gotovinom, IPS QR kodom ili preko eFakture (SEF), bez plaćanja unapred.",
    "next3Title": "Plaćanje po završetku vožnje",
    "noAddressResults": "Nema pronađenih adresa. Proverite unos ili dodajte broj ulice.",
    "ogImageAlt": "Aerodromski transfer Beograd — Book&Go prevoz do i od aerodroma Nikola Tesla",
    "oneWayLabel": "u jednom smeru · do 4 putnika",
    "pExtraKm": "+ 75 RSD po započetom km",
    "pOneWay": "u jednom smeru · do 4 putnika",
    "pageDesc": "Pouzdani aerodromski transferi Beograd – prevoz do i od aerodroma Nikola Tesla. Fiksne cene po zonama, jednostavna rezervacija i praćenje leta.",
    "pageTitle": "Aerodromski transfer Beograd | Book&Go",
    "phAddress": "Upišite ulicu i broj (npr. Bulevar Mihajla Pupina 10)",
    "phEmail": "npr. ime@primer.com",
    "phFirstName": "Vaše ime",
    "phFlight": "Npr. JU 123 (opciono)",
    "phLastName": "Vaše prezime",
    "phNotes": "Npr. broj ulaza, interfon, dečije sedište, više prtljaga...",
    "phPhone": "npr. +381 64 123 4567",
    "pickupIntro": "Bez žurbe i lutanja po parkingu. Pratimo vaš broj leta i usklađujemo dolazak vozača sa stvarnim vremenom sletanja na Terminal 2.",
    "pickupKicker": "Na aerodromu Nikola Tesla",
    "pickupTitle": "Kako izgleda doček po sletanju?",
    "pk1p": "Pratimo vaš let uživo i u skladu sa stvarnim vremenom sletanja organizujemo dolazak vozila.",
    "pk1t": "Avion sleće",
    "pk2p": "Po sletanju dobijate poruku sa podacima o vozilu i uputstvom za susret.",
    "pk2t": "Uključujete telefon",
    "pk3p": "Bez stresa i žurbe — razumno vreme za preuzimanje prtljaga uračunato je u dogovor.",
    "pk3t": "Prtljag i pasoška kontrola",
    "pk4p": "Nalazimo se na gornjem, odlaznom Terminalu 2 (ulazi 2, 3, 4 i 5).",
    "pk4t": "Susret na Terminalu 2",
    "pk5p": "Pomoć oko kofera i direktna privatna vožnja od vrata do vrata putničkim vozilom.",
    "pk5t": "Direktna vožnja do adrese",
    "priceIntro": "Cena zavisi isključivo od zone u kojoj se vaša adresa nalazi — u jednom smeru, bez taksimetra i bez doplate za prtljag.",
    "priceKicker": "Bez skrivenih troškova",
    "priceTitle": "Fiksne cene prevoza po zonama, poznate unapred",
    "quickWaMsg": "Zdravo Book&Go, želim da zakažem aerodromski transfer u Beogradu.",
    "quoteBasePriceLabel": "Osnovna cena rute",
    "quoteDropoffLabel": "Odredište",
    "quoteExtraKmLabel": "Dodatni kilometri preko 32 km",
    "quoteExtraStopsLabel": "Dodatna stajanja",
    "quoteFinalPriceLabel": "Ukupna fiksna cena",
    "quotePickupLabel": "Polazak",
    "quoteStopsSurchargeLabel": "Doplata za dodatna stajanja",
    "removeStop": "Ukloni stajanje",
    "resultHeading": "Fiksna cena za vašu zonu",
    "revBtn": "Pogledaj sve Google recenzije",
    "revIntro": "Iskustva putnika koji su koristili Book&Go aerodromski transfer u Beogradu.",
    "revKicker": "Google recenzije",
    "revTitle": "Šta kažu naši putnici",
    "rights": "Sva prava zadržana.",
    "s1p": "Izaberite smer do ili od Terminala 2, upišite adresu, datum, vreme, putnike i prtljag (uz opcione dodatne adrese ili dečije sedište) i kliknite „Izračunaj cenu“ da odmah vidite zonu i fiksnu cenu.",
    "s1t": "Unesite adresu i izračunajte fiksnu zonu",
    "s2p": "Upišite ime, prezime, broj telefona i broj leta, pa kliknite da li želite potvrdu preko WhatsApp-a ili Vibera — bez napuštanja sajta.",
    "s2t": "Popunite kontakt i izaberite kanal potvrde",
    "s3p": "Na izabrani kanal (WhatsApp ili Viber) u roku od sat vremena stiže vam poruka sa potvrdom i svim informacijama vezanim za transfer.",
    "s3t": "Potvrda stiže na WhatsApp ili Viber sa detaljima",
    "sedanImgAlt": "Udobno klimatizovano putničko vozilo Book&Go za aerodromski transfer",
    "stepsIntro": "Od unosa adrese do potvrđene vožnje u tri jasna koraka — bez registracije i bez plaćanja unapred.",
    "stepsKicker": "Tri jednostavna koraka",
    "stepsTitle": "Kako izgleda rezervacija transfera?",
    "stop0": "Bez dodatne adrese",
    "stop1": "1 dodatna adresa (+300 RSD)",
    "stop2": "2 dodatne adrese (+600 RSD)",
    "stop3": "3 dodatne adrese (+900 RSD)",
    "submittingBtn": "Slanje zahteva...",
    "swapTitle": "Zameni smer transfera",
    "topCallCenter24": "Call centar 07–24h",
    "topCity": "Beograd, Srbija",
    "topRides24": "Vožnje 00–24h",
    "trustRating": "5.0",
    "trustReviewsLabel": "Google recenzije",
    "vb1": "• Putnička vozila (do 4 putnika)",
    "vb2": "• Klima uređaj",
    "vb3": "• Dečije sedište na zahtev",
    "vehCopy": "Book&Go organizuje privatni transfer isključivo urednim, klimatizovanim putničkim vozilima za najviše četiri putnika. Ukoliko nosite više ili kabast prtljag, navedite tačan broj komada prtljaga.",
    "vehKicker": "Putnička vozila",
    "vehTitle": "Udobno putovanje putničkim vozilom",
    "viberAltHint": "Nemate WhatsApp? Izaberite Viber potvrdu:",
    "viberSecondaryBtn": "Zakaži preko Vibera",
    "waPrimaryBtn": "Zakaži preko WhatsApp-a",
    "whyIntro": "Od prvog dogovora do dolaska na željenu adresu, organizacija prevoza je jasna, brza i bez komplikacija.",
    "whyKicker": "Vaše vreme je važno",
    "whyTitle": "Transfer osmišljen oko putnika",
    "z1Label": "Zona 1",
    "z1Title": "Beograd do 25 km od aerodroma",
    "z2Label": "Zona 2",
    "z2Title": "Preko 25 km do 28 km",
    "z3Label": "Zona 3",
    "z3Title": "Preko 28 km do 32 km",
    "z4Label": "Zona 4+",
    "z4Title": "Preko 32 km od aerodroma",
    "zoneBadgePrefix": "Vaša zona:",
    "zoneExplainZ1": "Adresa pripada Zoni 1 (do 25 km, udaljenost {km} km) — važi fiksna cena od 2.500 RSD.",
    "zoneExplainZ2": "Adresa pripada Zoni 2 (preko 25 km do 28 km, udaljenost {km} km) — važi fiksna cena od 2.800 RSD.",
    "zoneExplainZ3": "Adresa pripada Zoni 3 (preko 28 km do 32 km, udaljenost {km} km) — važi fiksna cena od 3.300 RSD.",
    "zoneExplainZ4": "Adresa pripada Zoni 4+ (preko 32 km, udaljenost {km} km): osnovica 3.500 RSD + {extraKm} započetih km × 75 RSD ({extraKmRsd} RSD)."
  },
  "en": {
    "airportLocked": "Belgrade Nikola Tesla Airport — Terminal 2 (Departures)",
    "arrivalsImgAlt": "Passenger pickup at Belgrade Nikola Tesla Airport arrivals — Book&Go transfer",
    "badgePop": "Popular",
    "bookingRefLabel": "Booking ref",
    "calcBtn": "Calculate fare",
    "calcSub": "Passenger car · up to 4 guests",
    "calcTitle": "Book your transfer",
    "calculatingBtn": "Checking zone and fare...",
    "cashOnlyNote": "Pay at the end of the ride: cash, IPS QR code, or SEF e-invoice.",
    "childSeat": "Child seat required (free)",
    "clickZoneHint": "Calculate exact fare",
    "confirmChannelNote": "Selected confirmation channel:",
    "confirmNextHeading": "What happens next?",
    "confirmNotifWarnDesc": "Your request #{ref} has been saved, but automatic notification is temporarily delayed. For immediate confirmation, send us a one-click message or call us.",
    "confirmNotifWarnTitle": "Request saved — confirm via message",
    "confirmSummaryDateTime": "Schedule",
    "confirmSummaryPrice": "Transfer price",
    "confirmSummaryRoute": "Route",
    "confirmTitle": "Booking request received",
    "contactStepTitle": "Enter your details and finish booking",
    "corpBenefits": [
      "Transfers for employees, executives, and business guests",
      "Airport meet & greet with flight tracking and welcome sign",
      "Monthly invoicing and corporate bank transfer billing",
      "Contracted fixed corporate rates with no hidden fees",
      "Priority scheduling and a reliable partner for regular flights",
      "Fast direct 24/7 communication via WhatsApp and Viber"
    ],
    "corpCtaBtn": "Request a business offer",
    "corpCtaText": "Message us directly on WhatsApp and we will prepare tailored terms for your company, hotel, or agency.",
    "corpCtaTitle": "Start a business partnership",
    "corpDesc1": "Book&Go provides reliable airport transfers for companies, hotels, travel agencies, and event organizers in Belgrade, with punctuality, clean vehicles, and professional drivers.",
    "corpDesc2": "We offer fixed contracted zone rates, effortless booking for multiple travelers or recurring flights, and transparent monthly invoicing via bank transfer.",
    "corpImgAlt": "Corporate airport transfer Belgrade — Book&Go business partnership",
    "corpKicker": "Business partnership",
    "corpTitle": "Corporate airport transfers for companies and partners",
    "corpWaMsg": "Hello Book&Go, we are interested in a business partnership and corporate airport transfers in Belgrade. Please share more details on your terms.",
    "ctaBtn": "Calculate fare",
    "ctaCopy": "Enter your address, choose WhatsApp or Viber confirmation, and pay after the ride by cash, IPS QR, or SEF e-invoice.",
    "ctaTitle": "Ready to go? Check your zone and fixed fare.",
    "dirFromAirport": "From the airport",
    "dirToAirport": "To the airport",
    "disclaimer": "Price is fixed and paid at the end of the ride (cash, IPS QR, or SEF e-invoice).",
    "durationLabel": "Estimated time",
    "errAutocompleteUnavailable": "Address suggestions are temporarily unavailable. Please try again in a moment.",
    "errEmailInvalid": "Please enter a valid email address (e.g. name@example.com) or leave the field blank.",
    "errExtraStopMissing": "Please enter and select a valid address for extra stop #{n}.",
    "errFillStep1": "Please enter your address, date, and time.",
    "errFillStep2": "Please enter your first name, last name, and phone number.",
    "errPhoneInvalid": "Please enter a valid phone number (at least 7 digits).",
    "errPickAddress": "Could not find this address. Please enter street and city.",
    "errRouteNotFound": "Could not calculate the route for this address. Please select a more specific address from the list and try again.",
    "errSubmitFailed": "Failed to submit your request. Your details are preserved — please try again or contact us by phone.",
    "extraAddressPlaceholder": "Extra stop address #",
    "extraStopsExplain": "Includes {count} extra stop(s) (+{rsd} RSD), with all stops included in the total route mileage.",
    "extraToggleClose": "Hide optional extras",
    "extraToggleOpen": "Optional: extra address (+300 RSD), child seat",
    "eyebrow": "Belgrade · Nikola Tesla Airport · 24/7",
    "f1p": "Pickup at your address and direct drive to your destination.",
    "f1t": "Door-to-door",
    "f2p": "Available day and night with prior arrangement.",
    "f2t": "24/7 availability",
    "f3p": "Zone and km rates are clear upfront, with extra stops shown separately.",
    "f3t": "Clear pricing",
    "f4p": "Request a child seat at no extra charge.",
    "f4t": "Family friendly",
    "f5p": "Send details via WhatsApp or Viber for direct confirmation.",
    "f5t": "Easy booking",
    "fallbackCallBtn": "Call now",
    "fallbackWaBtn": "Send request via WhatsApp",
    "faqIntro": "Answers to common questions before booking.",
    "faqKicker": "Helpful info",
    "faqTitle": "Frequently asked questions",
    "faqs": [
      {
        "q": "How far in advance should I book a vehicle?",
        "a": "We recommend booking at least one day in advance to guarantee your preferred time slot. If you need a ride on shorter notice, please message us immediately via WhatsApp or Viber to check current vehicle availability."
      },
      {
        "q": "How do zones and fixed fares work?",
        "a": "Zone 1 (up to 25 km) is 2,500 RSD, Zone 2 (25–28 km) is 2,800 RSD, Zone 3 (28–32 km) is 3,300 RSD, and Zone 4+ (over 32 km) is 3,500 RSD + 75 RSD per started km."
      },
      {
        "q": "What happens after I click WhatsApp or Viber booking?",
        "a": "Your request is completed right on the site. We send full confirmation details to WhatsApp or Viber within 1 hour, and reconfirm 30–45 minutes before pickup."
      },
      {
        "q": "How do I pay for the ride?",
        "a": "You pay at the end of the ride — by cash, IPS QR code, or corporate e-invoice (SEF). The fare is fixed with no advance prepayment."
      },
      {
        "q": "How much does an extra address along the route cost?",
        "a": "Each additional stop (address) along the route costs +300 RSD."
      },
      {
        "q": "Do you offer vans for larger groups?",
        "a": "No, we operate exclusively private passenger cars with a capacity of up to 4 passengers. For larger groups, we solve this by sending multiple cars, which in practice is also more affordable than renting a van."
      },
      {
        "q": "Is there an extra charge for luggage or a child seat?",
        "a": "Standard luggage and a child seat are completely free of charge."
      }
    ],
    "footAvail": "24/7 by prior arrangement",
    "footBrand": "Private passenger-car airport transfers in Belgrade. Fixed zone pricing, door-to-door.",
    "footContact": "Contact & booking",
    "footLinks": "Quick links",
    "footSocial": "Social & reviews",
    "footSub": "Belgrade Airport Transfers",
    "heroBtnBook": "Calculate fare",
    "heroCopy": "Private passenger-car transfer to and from Nikola Tesla Airport Terminal 2. Fixed zone pricing with no prepayment — pay at the end of the ride by cash, IPS QR code, or SEF e-invoice.",
    "heroImgAlt": "Book&Go private airport transfer Belgrade — Nikola Tesla Airport",
    "heroTitleEm": "Airport Transfers",
    "heroTitleStart": "Belgrade ",
    "hp1": "Fixed zone pricing",
    "hp2": "24/7 availability",
    "hp3": "Cash, IPS QR & SEF",
    "inc1": "Standard luggage free",
    "inc2": "Free child seat",
    "inc3": "Extra address stop: +300 RSD",
    "inc4": "Pay after ride: cash, IPS QR, SEF e-invoice",
    "kmLabel": "Route to Terminal 2",
    "lblBags": "Luggage pieces",
    "lblDate": "Date",
    "lblDropoff": "Drop-off address",
    "lblEmail": "Email (optional, for confirmation)",
    "lblExtraStops": "Extra addresses along the way (+300 RSD each)",
    "lblFirstName": "First name",
    "lblFlight": "Flight number (optional)",
    "lblLastName": "Last name",
    "lblNotes": "Notes for driver (optional)",
    "lblPassengers": "Passengers (max 4)",
    "lblPhone": "Phone number",
    "lblPickup": "Pickup address",
    "lblTime": "Time",
    "moveStopDown": "Move stop down",
    "moveStopUp": "Move stop up",
    "navBooking": "Booking",
    "navCta": "Calculate fare",
    "navFaq": "FAQ",
    "navHow": "How it works",
    "navPrices": "Pricing",
    "navReviews": "Reviews",
    "newBookingBtn": "New booking",
    "next1Desc": "We will send a {channel} message to {phone} with full reservation details (zone, route, fixed fare, and pickup time).",
    "next1Title": "Expect confirmation within 1 hour",
    "next2Desc": "We will contact you 30 to 45 minutes before the scheduled pickup to reconfirm your departure.",
    "next2Title": "Final check-in 30 to 45 min before pickup",
    "next3Desc": "Your fare of {price} RSD is fixed — pay by cash, IPS QR code, or corporate e-invoice (SEF) with no advance prepayment.",
    "next3Title": "Payment after the ride",
    "noAddressResults": "No addresses found. Please check your input or add a street number.",
    "ogImageAlt": "Airport Transfer Belgrade — Book&Go private ride to and from Nikola Tesla Airport",
    "oneWayLabel": "one way · up to 4 guests",
    "pExtraKm": "+ 75 RSD per started km",
    "pOneWay": "one way · up to 4 guests",
    "pageDesc": "Book your airport transfer in Belgrade with Book&Go. Reliable private transfers to and from Belgrade Nikola Tesla Airport with fixed prices and easy booking.",
    "pageTitle": "Airport Transfer Belgrade | Book&Go",
    "phAddress": "Enter street and number (e.g. Kneza Miloša 10, Belgrade)",
    "phEmail": "e.g. name@example.com",
    "phFirstName": "Your first name",
    "phFlight": "E.g. JU 123 (optional)",
    "phLastName": "Your last name",
    "phNotes": "E.g. entrance number, intercom, child seat, extra luggage...",
    "phPhone": "e.g. +381 64 123 4567",
    "pickupIntro": "We track your flight and align driver arrival with Terminal 2 landings.",
    "pickupKicker": "At Nikola Tesla Airport",
    "pickupTitle": "What does airport pickup look like?",
    "pk1p": "We track your flight live and schedule the vehicle arrival according to the actual landing time.",
    "pk1t": "The plane lands",
    "pk2p": "Upon landing, you receive a message with the vehicle details and meeting instructions.",
    "pk2t": "Switch on your phone",
    "pk3p": "Reasonable waiting time for baggage is included.",
    "pk3t": "Baggage & passport control",
    "pk4p": "We meet at the upper Departures level of Terminal 2 (entrances 2, 3, 4, and 5).",
    "pk4t": "Meet at Terminal 2",
    "pk5p": "Private non-stop transfer straight to your address.",
    "pk5t": "Direct door-to-door ride",
    "priceIntro": "The fare depends solely on the zone your address belongs to — one way, no taximeter, and free standard luggage.",
    "priceKicker": "No hidden fees",
    "priceTitle": "Fixed airport transfer fares by zone, known upfront",
    "quickWaMsg": "Hello Book&Go, I would like to book an airport transfer in Belgrade.",
    "quoteBasePriceLabel": "Base route fare",
    "quoteDropoffLabel": "Drop-off",
    "quoteExtraKmLabel": "Extra kilometers over 32 km",
    "quoteExtraStopsLabel": "Extra stops",
    "quoteFinalPriceLabel": "Total fixed price",
    "quotePickupLabel": "Pickup",
    "quoteStopsSurchargeLabel": "Extra stops surcharge",
    "removeStop": "Remove stop",
    "resultHeading": "Fixed fare for your zone",
    "revBtn": "View all Google reviews",
    "revIntro": "Feedback from travelers who rode with Book&Go in Belgrade.",
    "revKicker": "Google Reviews",
    "revTitle": "What our passengers say",
    "rights": "All rights reserved.",
    "s1p": "Choose direction to or from Terminal 2, enter your address, date, time, passengers, and bags (plus optional extra stops or child seat), and click Calculate fare.",
    "s1t": "Enter address and check your fixed zone",
    "s2p": "Enter your name, phone number, and flight number, then choose whether you prefer WhatsApp or Viber confirmation right on the page.",
    "s2t": "Add contact details & pick confirmation app",
    "s3p": "Within 1 hour, you will receive a confirmation message on your chosen app (WhatsApp or Viber) with all information related to your transfer.",
    "s3t": "Confirmation arrives on WhatsApp or Viber with details",
    "sedanImgAlt": "Comfortable air-conditioned Book&Go sedan for airport transfer",
    "stepsIntro": "From entering your address to confirmed pickup in three clear steps — no account and no prepayment.",
    "stepsKicker": "Three simple steps",
    "stepsTitle": "How does booking a transfer work?",
    "stop0": "No extra address",
    "stop1": "1 extra address (+300 RSD)",
    "stop2": "2 extra addresses (+600 RSD)",
    "stop3": "3 extra addresses (+900 RSD)",
    "submittingBtn": "Sending request...",
    "swapTitle": "Swap transfer direction",
    "topCallCenter24": "Call Center 07–24h",
    "topCity": "Belgrade, Serbia",
    "topRides24": "Rides 24/7",
    "trustRating": "5.0",
    "trustReviewsLabel": "Google Reviews",
    "vb1": "• Passenger cars (up to 4 guests)",
    "vb2": "• Air conditioning",
    "vb3": "• Child seat on request",
    "vehCopy": "Book&Go operates private transfers exclusively with clean, air-conditioned passenger cars for up to 4 guests.",
    "vehKicker": "Passenger cars",
    "vehTitle": "Comfortable travel by passenger car",
    "viberAltHint": "No WhatsApp? Choose Viber confirmation:",
    "viberSecondaryBtn": "Book via Viber",
    "waPrimaryBtn": "Book via WhatsApp",
    "whyIntro": "From initial inquiry to arrival, everything is clear, fast, and hassle-free.",
    "whyKicker": "Your time matters",
    "whyTitle": "Transfers built around passengers",
    "z1Label": "Zone 1",
    "z1Title": "Up to 25 km from airport",
    "z2Label": "Zone 2",
    "z2Title": "Over 25 km to 28 km",
    "z3Label": "Zone 3",
    "z3Title": "Over 28 km to 32 km",
    "z4Label": "Zone 4+",
    "z4Title": "Over 32 km from airport",
    "zoneBadgePrefix": "Your zone:",
    "zoneExplainZ1": "Address belongs to Zone 1 (up to 25 km, distance {km} km) — fixed fare 2,500 RSD.",
    "zoneExplainZ2": "Address belongs to Zone 2 (25 to 28 km, distance {km} km) — fixed fare 2,800 RSD.",
    "zoneExplainZ3": "Address belongs to Zone 3 (28 to 32 km, distance {km} km) — fixed fare 3,300 RSD.",
    "zoneExplainZ4": "Address belongs to Zone 4+ (over 32 km, distance {km} km): base 3,500 RSD + {extraKm} started km × 75 RSD ({extraKmRsd} RSD)."
  },
  "ru": {
    "airportLocked": "Аэропорт Никола Тесла — Терминал 2 (Вылет)",
    "arrivalsImgAlt": "Встреча пассажиров в зоне прилёта аэропорта Никола Тесла Белград — Book&Go",
    "badgePop": "Популярно",
    "bookingRefLabel": "Номер заявки",
    "calcBtn": "Рассчитать цену",
    "calcSub": "Легковое авто · до 4 чел.",
    "calcTitle": "Заказ трансфера",
    "calculatingBtn": "Определяем зону и цену...",
    "cashOnlyNote": "Оплата после поездки: наличные, IPS QR-код или eFaktura (SEF).",
    "childSeat": "Нужно детское кресло (бесплатно)",
    "clickZoneHint": "Рассчитать точную цену",
    "confirmChannelNote": "Выбранный канал подтверждения:",
    "confirmNextHeading": "Что дальше?",
    "confirmNotifWarnDesc": "Ваша заявка #{ref} сохранена в системе, но автоматическое уведомление временно задерживается. Для быстрого подтверждения отправьте сообщение в один клик или позвоните нам.",
    "confirmNotifWarnTitle": "Заявка сохранена — подтвердите сообщением",
    "confirmSummaryDateTime": "Время",
    "confirmSummaryPrice": "Стоимость трансфера",
    "confirmSummaryRoute": "Маршрут",
    "confirmTitle": "Заявка на трансфер успешно принята",
    "contactStepTitle": "Введите данные и завершите заказ",
    "corpBenefits": [
      "Трансферы для сотрудников, руководства и деловых гостей",
      "Встреча в аэропорту с отслеживанием рейса и именной табличкой",
      "Ежемесячное выставление счетов и безналичная оплата",
      "Договорные фиксированные корпоративные тарифы без скрытых доплат",
      "Приоритетное бронирование и надёжный партнёр для регулярных рейсов",
      "Быстрая прямая связь и поддержка 24/7 в WhatsApp и Viber"
    ],
    "corpCtaBtn": "Запросить деловое предложение",
    "corpCtaText": "Напишите нам напрямую в WhatsApp, и мы подготовим индивидуальные условия для вашей компании, отеля или агентства.",
    "corpCtaTitle": "Начнём деловое сотрудничество",
    "corpDesc1": "Book&Go обеспечивает надёжный трансфер в/из аэропорта для компаний, отелей, туристических агентств и организаторов мероприятий в Белграде — точно в срок, на ухоженных автомобилях и с профессиональными водителями.",
    "corpDesc2": "Мы предоставляем фиксированные договорные тарифы по зонам, удобное бронирование для сотрудников и регулярных рейсов, а также прозрачное ежемесячное выставление счетов.",
    "corpImgAlt": "Корпоративный трансфер в аэропорт Белграда — Book&Go для бизнеса",
    "corpKicker": "Деловое сотрудничество",
    "corpTitle": "Корпоративные трансферы в аэропорт для компаний и партнёров",
    "corpWaMsg": "Здравствуйте, Book&Go! Нас интересует деловое сотрудничество и корпоративные трансферы в/из аэропорта Белграда. Подскажите, пожалуйста, условия.",
    "ctaBtn": "Рассчитать цену",
    "ctaCopy": "Введите адрес, выберите WhatsApp или Viber и оплатите после поездки — наличными, IPS QR или по eFaktura (SEF).",
    "ctaTitle": "Готовы к поездке? Проверьте свою зону и цену.",
    "dirFromAirport": "Из аэропорта",
    "dirToAirport": "В аэропорт",
    "disclaimer": "Цена фиксирована и оплачивается по завершении поездки (наличные, IPS QR или eFaktura / SEF).",
    "durationLabel": "Время в пути",
    "errAutocompleteUnavailable": "Подсказки адресов временно недоступны. Попробуйте снова через мгновение.",
    "errEmailInvalid": "Введите корректный e-mail (например, name@example.com) или оставьте поле пустым.",
    "errExtraStopMissing": "Укажите и выберите корректный адрес для дополнительной остановки №{n}.",
    "errFillStep1": "Пожалуйста, укажите адрес, дату и время поездки.",
    "errFillStep2": "Пожалуйста, укажите имя, фамилию и номер телефона.",
    "errPhoneInvalid": "Введите корректный номер телефона (минимум 7 цифр).",
    "errPickAddress": "Не удалось найти адрес. Уточните улицу и город.",
    "errRouteNotFound": "Не удалось рассчитать маршрут для указанного адреса. Выберите более точный адрес из списка и попробуйте снова.",
    "errSubmitFailed": "Не удалось отправить заявку. Ваши данные сохранены — попробуйте ещё раз или свяжитесь с нами по телефону.",
    "extraAddressPlaceholder": "Адрес доп. остановки №",
    "extraStopsExplain": "Дополнительные остановки: {count} (доплата +{rsd} RSD). Все остановки учтены в общей длине маршрута.",
    "extraToggleClose": "Скрыть доп. опции",
    "extraToggleOpen": "Дополнительно: доп. адрес (+300 RSD), детское кресло",
    "eyebrow": "Белград · Аэропорт Никола Тесла · 0–24",
    "f1p": "Подача по указанному адресу и поездка прямо до цели.",
    "f1t": "От двери до двери",
    "f2p": "Работаем днём и ночью по предварительному согласованию.",
    "f2t": "Круглосуточно 0–24",
    "f3p": "Тарифы по зонам известны заранее, остановки указаны отдельно.",
    "f3t": "Понятный расчёт",
    "f4p": "Детское кресло можно отметить без доплаты.",
    "f4t": "Для семей с детьми",
    "f5p": "Отправьте данные через WhatsApp или Viber.",
    "f5t": "Удобная заявка",
    "fallbackCallBtn": "Позвонить сейчас",
    "fallbackWaBtn": "Отправить заявку в WhatsApp",
    "faqIntro": "Ответы на частые вопросы перед заказом.",
    "faqKicker": "Полезная информация",
    "faqTitle": "Частые вопросы",
    "faqs": [
      {
        "q": "За сколько времени заранее нужно бронировать автомобиль?",
        "a": "Рекомендуем бронировать автомобиль минимум за один день заранее, чтобы гарантировать нужное время подачи. Если машина нужна срочно, сразу напишите нам в WhatsApp или Viber для проверки текущей доступности автомобилей."
      },
      {
        "q": "Как работают зоны и фиксированные цены?",
        "a": "Зона 1 (до 25 км) — 2.500 RSD, Зона 2 (25–28 км) — 2.800 RSD, Зона 3 (28–32 км) — 3.300 RSD, Зона 4+ (свыше 32 км) — 3.500 RSD + 75 RSD за начатый км."
      },
      {
        "q": "Что происходит после нажатия кнопки WhatsApp или Viber?",
        "a": "Заявка оформляется сразу на сайте. В течение часа придёт подтверждение на выбранный мессенджер, а за 30–45 минут до выезда мы свяжемся для финального подтверждения."
      },
      {
        "q": "Как оплачивается поездка?",
        "a": "Оплата производится по завершении поездки — наличными, через IPS QR-код или по безналичному расчёту (eFaktura / SEF) для компаний."
      },
      {
        "q": "Сколько стоит дополнительный адрес по пути?",
        "a": "Каждая дополнительная остановка (адрес) на маршруте оплачивается дополнительно по 300 RSD."
      },
      {
        "q": "Есть ли у вас минивэны для больших групп?",
        "a": "Нет, мы работаем исключительно на легковых автомобилях вместимостью до 4 пассажиров. Для больших групп мы решаем эту задачу подачей нескольких автомобилей, что на практике ещё и выгоднее, чем аренда минивэна."
      },
      {
        "q": "Нужно ли доплачивать за багаж или детское кресло?",
        "a": "Стандартный багаж и детское кресло предоставляются полностью бесплатно."
      }
    ],
    "footAvail": "0–24 по договорённости",
    "footBrand": "Частные трансферы в аэропорт Белграда на легковых авто. Фиксированные цены по зонам.",
    "footContact": "Контакты и бронь",
    "footLinks": "Быстрые ссылки",
    "footSocial": "Соцсети и отзывы",
    "footSub": "Трансферы в аэропорт Белграда",
    "heroBtnBook": "Рассчитать цену",
    "heroCopy": "Индивидуальный трансфер на легковом автомобиле в Терминал 2 и обратно. Фиксированные цены по зонам, оплата после поездки наличными, IPS QR-кодом или по eFaktura (SEF).",
    "heroImgAlt": "Частный трансфер в аэропорт Белграда Book&Go — аэропорт Никола Тесла",
    "heroTitleEm": "аэропорта Белграда",
    "heroTitleStart": "Трансфер в/из ",
    "hp1": "Фиксированные цены по зонам",
    "hp2": "Доступно 24/7",
    "hp3": "Наличные, IPS QR и SEF",
    "inc1": "Стандартный багаж бесплатно",
    "inc2": "Детское кресло бесплатно",
    "inc3": "Доп. адрес по пути: +300 RSD",
    "inc4": "Оплата после поездки: наличные, IPS QR, SEF",
    "kmLabel": "Маршрут до Терминала 2",
    "lblBags": "Места багажа",
    "lblDate": "Дата",
    "lblDropoff": "Адрес назначения",
    "lblEmail": "E-mail (необязательно, для подтверждения)",
    "lblExtraStops": "Дополнительные адреса по пути (+300 RSD каждый)",
    "lblFirstName": "Имя",
    "lblFlight": "Номер рейса (необязательно)",
    "lblLastName": "Фамилия",
    "lblNotes": "Комментарий для водителя (необязательно)",
    "lblPassengers": "Пассажиры (макс. 4)",
    "lblPhone": "Номер телефона",
    "lblPickup": "Адрес подачи",
    "lblTime": "Время",
    "moveStopDown": "Переместить остановку ниже",
    "moveStopUp": "Переместить остановку выше",
    "navBooking": "Бронирование",
    "navCta": "Рассчитать цену",
    "navFaq": "Вопросы",
    "navHow": "Как это работает",
    "navPrices": "Цены",
    "navReviews": "Отзывы",
    "newBookingBtn": "Новый заказ",
    "next1Desc": "На ваш {channel} ({phone}) придёт сообщение со всеми деталями бронирования (зона, маршрут, фиксированная цена и время подачи).",
    "next1Title": "Ожидайте подтверждение в течение 1 часа",
    "next2Desc": "Мы свяжемся с вами за 30–45 минут до назначенного времени для финального подтверждения.",
    "next2Title": "Повторное подтверждение за 30–45 мин до выезда",
    "next3Desc": "Цена {price} RSD фиксирована — оплата наличными, IPS QR-кодом или по eFaktura (SEF), без предоплаты.",
    "next3Title": "Оплата по завершении поездки",
    "noAddressResults": "Адреса не найдены. Проверьте ввод или укажите номер дома.",
    "ogImageAlt": "Трансфер из аэропорта Белграда — Book&Go в/из аэропорта Никола Тесла",
    "oneWayLabel": "в одну сторону · до 4 чел.",
    "pExtraKm": "+ 75 RSD за начатый км",
    "pOneWay": "в одну сторону · до 4 чел.",
    "pageDesc": "Закажите трансфер из аэропорта Белграда с Book&Go. Надёжная поездка в аэропорт Никола Тесла и обратно по фиксированной цене с удобным бронированием.",
    "pageTitle": "Трансфер из аэропорта Белграда | Book&Go",
    "phAddress": "Введите улицу и дом (напр. Kneza Miloša 10, Beograd)",
    "phEmail": "напр. name@example.com",
    "phFirstName": "Ваше имя",
    "phFlight": "Напр. JU 123 (необязательно)",
    "phLastName": "Ваша фамилия",
    "phNotes": "Напр. подъезд, домофон, детское кресло, дополнительный багаж...",
    "phPhone": "напр. +381 64 123 4567",
    "pickupIntro": "Мы отслеживаем рейс и подстраиваем подачу к Терминалу 2.",
    "pickupKicker": "В аэропорту Никола Тесла",
    "pickupTitle": "Как проходит встреча после прилёта?",
    "pk1p": "Мы отслеживаем ваш рейс в реальном времени и организуем подачу автомобиля по фактическому времени посадки.",
    "pk1t": "Самолёт приземляется",
    "pk2p": "После прилёта вы получаете сообщение с данными автомобиля и инструкцией по встрече.",
    "pk2t": "Включаете телефон",
    "pk3p": "Время на получение багажа учтено.",
    "pk3t": "Багаж и контроль",
    "pk4p": "Встречаемся на верхнем уровне вылета Терминала 2 (входы 2, 3, 4 и 5).",
    "pk4t": "Встреча у Терминала 2",
    "pk5p": "Поездка от двери до двери.",
    "pk5t": "Прямая поездка до адреса",
    "priceIntro": "Стоимость зависит только от зоны вашего адреса — в одну сторону, без счётчика.",
    "priceKicker": "Без скрытых доплат",
    "priceTitle": "Фиксированные цены по зонам, известные заранее",
    "quickWaMsg": "Здравствуйте, Book&Go! Хочу заказать трансфер в/из аэропорта Белграда.",
    "quoteBasePriceLabel": "Базовый тариф маршрута",
    "quoteDropoffLabel": "Куда",
    "quoteExtraKmLabel": "Доп. километры свыше 32 км",
    "quoteExtraStopsLabel": "Доп. остановки",
    "quoteFinalPriceLabel": "Итоговая фиксированная цена",
    "quotePickupLabel": "Откуда",
    "quoteStopsSurchargeLabel": "Доплата за доп. остановки",
    "removeStop": "Удалить остановку",
    "resultHeading": "Фиксированная цена для вашей зоны",
    "revBtn": "Смотреть все отзывы Google",
    "revIntro": "Отзывы о поездках с Book&Go в Белграде.",
    "revKicker": "Отзывы Google",
    "revTitle": "Что говорят наши пассажиры",
    "rights": "Все права защищены.",
    "s1p": "Выберите направление в/из Терминала 2, введите адрес, дату и время и нажмите «Рассчитать цену».",
    "s1t": "Укажите адрес и узнайте фиксированную зону",
    "s2p": "Введите имя, фамилию, телефон и номер рейса и нажмите WhatsApp или Viber — прямо на сайте.",
    "s2t": "Укажите контакты и выберите мессенджер",
    "s3p": "В течение часа в выбранный мессенджер (WhatsApp или Viber) придёт подтверждение со всей информацией по трансферу.",
    "s3t": "Подтверждение придёт в WhatsApp или Viber с деталями",
    "sedanImgAlt": "Комфортный автомобиль Book&Go с кондиционером для трансфера в аэропорт",
    "stepsIntro": "От ввода адреса до подтверждения в три шага.",
    "stepsKicker": "Три простых шага",
    "stepsTitle": "Как проходит бронирование трансфера?",
    "stop0": "Без доп. адреса",
    "stop1": "1 доп. адрес (+300 RSD)",
    "stop2": "2 доп. адреса (+600 RSD)",
    "stop3": "3 доп. адреса (+900 RSD)",
    "submittingBtn": "Отправка заявки...",
    "swapTitle": "Поменять направление трансфера",
    "topCallCenter24": "Колл-центр 07–24ч",
    "topCity": "Белград, Сербия",
    "topRides24": "Поездки 24/7",
    "trustRating": "5.0",
    "trustReviewsLabel": "Отзывы Google",
    "vb1": "• Легковые авто (до 4 чел.)",
    "vb2": "• Кондиционер",
    "vb3": "• Детское кресло по запросу",
    "vehCopy": "Индивидуальные трансферы на автомобилях с кондиционером до 4 пассажиров.",
    "vehKicker": "Легковые автомобили",
    "vehTitle": "Комфортная поездка на легковом авто",
    "viberAltHint": "Нет WhatsApp? Выберите подтверждение в Viber:",
    "viberSecondaryBtn": "Заказать через Viber",
    "waPrimaryBtn": "Заказать через WhatsApp",
    "whyIntro": "От первого сообщения до приезда — всё просто и понятно.",
    "whyKicker": "Ваше время важно",
    "whyTitle": "Трансфер с заботой о пассажирах",
    "z1Label": "Зона 1",
    "z1Title": "До 25 км от аэропорта",
    "z2Label": "Зона 2",
    "z2Title": "От 25 км до 28 км",
    "z3Label": "Зона 3",
    "z3Title": "От 28 км до 32 км",
    "z4Label": "Зона 4+",
    "z4Title": "Свыше 32 км от аэропорта",
    "zoneBadgePrefix": "Ваша зона:",
    "zoneExplainZ1": "Адрес относится к Зоне 1 (до 25 км, расстояние {km} км) — фиксированная цена 2.500 RSD.",
    "zoneExplainZ2": "Адрес относится к Зоне 2 (от 25 до 28 км, расстояние {km} км) — фиксированная цена 2.800 RSD.",
    "zoneExplainZ3": "Адрес относится к Зоне 3 (от 28 до 32 км, расстояние {km} км) — фиксированная цена 3.300 RSD.",
    "zoneExplainZ4": "Адрес относится к Зоне 4+ (свыше 32 км, расстояние {km} км): база 3.500 RSD + {extraKm} нач. км × 75 RSD ({extraKmRsd} RSD)."
  }
};
