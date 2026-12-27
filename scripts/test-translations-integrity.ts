import assert from 'node:assert/strict';
import path from 'node:path';
import {
  EXPECTED_CANONICAL_TRANSLATIONS_CONTENT_SHA256,
  EXPECTED_CONTACT_KEYS,
  EXPECTED_CORP_BENEFITS_COUNT,
  EXPECTED_FAQS_COUNT,
  EXPECTED_KEYS_PER_LANG,
  HISTORICAL_ORIGINAL_TRANSLATIONS_FILE_SHA256,
  KNOWN_VERIFIED_TRANSLATIONS_FILE_PROVENANCE,
  OWNER_UPDATED_TRANSLATIONS_FILE_SHA256,
  PRICING_11K_UPDATED_TRANSLATIONS_FILE_SHA256,
  RECONSTRUCTED_TRANSLATIONS_FILE_SHA256,
  REFORMATTED_VERIFIED_TRANSLATIONS_FILE_SHA256,
  assertTranslationsIntegrity,
  canonicalizeJsonValue,
  computeCanonicalTranslationsSha256,
  formatTranslationsIntegritySummary,
  getActiveTranslationsPayload,
  resolveVerifiedTranslationsFileProvenance,
  type TranslationsIntegrityPayload,
} from './helpers/translationsIntegrity.ts';

const ROOT = path.resolve(process.cwd());

function clonePayload(base: TranslationsIntegrityPayload): TranslationsIntegrityPayload {
  return JSON.parse(JSON.stringify(base)) as TranslationsIntegrityPayload;
}

function runTests(): void {
  console.log('=== ZADATAK 11E.3 — CANONICAL TRANSLATIONS INTEGRITY TESTS ===\n');

  const active = getActiveTranslationsPayload();

  // 1. Active src/data/translations.ts passes canonical integrity & matches expected hash
  const result = assertTranslationsIntegrity(ROOT, active);
  assert.equal(
    result.canonicalSha256,
    EXPECTED_CANONICAL_TRANSLATIONS_CONTENT_SHA256,
    'Active canonical SHA-256 must match exact verified reference'
  );
  assert.equal(
    HISTORICAL_ORIGINAL_TRANSLATIONS_FILE_SHA256,
    'c19e958e6461d35880bec3d95c9ad0ef14d3a9aadd4d31915f19fa3cb2db4884',
    'Historical original file SHA-256 constant must be preserved'
  );
  assert.equal(
    RECONSTRUCTED_TRANSLATIONS_FILE_SHA256,
    '978ce42c46ec87013c4632b89f14caa2c1f77b101f33b8d2fe0e3862c3706e88',
    'Reconstructed (11E) file SHA-256 constant must be preserved'
  );
  assert.equal(
    REFORMATTED_VERIFIED_TRANSLATIONS_FILE_SHA256,
    'b19af6b484160ce760069e663d4f18945a7d0b946785d6bb45d6a4b8c1ac8d92',
    'Reformatted-verified (11G) file SHA-256 constant must be preserved'
  );
  assert.equal(
    KNOWN_VERIFIED_TRANSLATIONS_FILE_PROVENANCE[result.fileSha256],
    result.fileProvenance,
    'Active file SHA-256 must map strictly to its audited provenance'
  );
  assert.equal(result.fileSha256, PRICING_11K_UPDATED_TRANSLATIONS_FILE_SHA256);
  assert.equal(result.fileProvenance, 'owner-updated-11k');
  assert.notEqual(
    result.fileSha256,
    HISTORICAL_ORIGINAL_TRANSLATIONS_FILE_SHA256,
    'Updated file must NEVER be misrepresented as the historical original'
  );
  console.log(`  [PASS] 1. Aktivni translations.ts prolazi kanonsku i allowlist proveru (${formatTranslationsIntegritySummary(result)})`);

  // 2. Deterministic key-order invariance across contacts, languages, dict keys, and FAQ keys
  const reverseObj = <T extends object>(input: T): T => {
    const src = input as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(src).reverse()) {
      out[k] = src[k];
    }
    return out as T;
  };
  const reorderedPayload: TranslationsIntegrityPayload = {
    contacts: reverseObj(clonePayload(active).contacts),
    translations: {
      ru: {
        ...reverseObj(clonePayload(active).translations.ru as unknown as Record<string, unknown>),
        faqs: clonePayload(active).translations.ru.faqs.map((f) => ({ a: f.a, q: f.q })),
      },
      sr: {
        ...reverseObj(clonePayload(active).translations.sr as unknown as Record<string, unknown>),
        faqs: clonePayload(active).translations.sr.faqs.map((f) => ({ a: f.a, q: f.q })),
      },
      en: {
        ...reverseObj(clonePayload(active).translations.en as unknown as Record<string, unknown>),
        faqs: clonePayload(active).translations.en.faqs.map((f) => ({ a: f.a, q: f.q })),
      },
    } as TranslationsIntegrityPayload['translations'],
  };
  const reorderedSha = computeCanonicalTranslationsSha256(reorderedPayload);
  assert.equal(
    reorderedSha,
    EXPECTED_CANONICAL_TRANSLATIONS_CONTENT_SHA256,
    'Shuffled object key order must produce identical canonical SHA-256'
  );
  console.log('  [PASS] 2. Determinističnost: izmešan redosled ključeva daje identičan kanonski SHA-256');

  // 3. Negative test: mutating ANY of the 6 contact constants MUST fail
  for (const contactKey of EXPECTED_CONTACT_KEYS) {
    const mutated = clonePayload(active);
    mutated.contacts[contactKey] = mutated.contacts[contactKey] + 'X';
    assert.throws(
      () => assertTranslationsIntegrity(ROOT, mutated),
      /Canonical SHA-256/,
      `Mutating contact constant ${contactKey} MUST fail integrity check`
    );
  }
  console.log(`  [PASS] 3. Negativni test: izmena svake od ${EXPECTED_CONTACT_KEYS.length} kontaktnih konstanti obara proveru`);

  // 4. Negative test: mutating any SR / EN / RU translation string MUST fail
  {
    const mutatedSr = clonePayload(active);
    mutatedSr.translations.sr.heroTitleStart = mutatedSr.translations.sr.heroTitleStart + '.';
    assert.throws(() => assertTranslationsIntegrity(ROOT, mutatedSr), /Canonical SHA-256/);

    const mutatedEn = clonePayload(active);
    mutatedEn.translations.en.pageTitle = mutatedEn.translations.en.pageTitle.replace('Belgrade', 'Beograd');
    assert.throws(() => assertTranslationsIntegrity(ROOT, mutatedEn), /Canonical SHA-256/);

    const mutatedRu = clonePayload(active);
    mutatedRu.translations.ru.zoneExplainZ4 = mutatedRu.translations.ru.zoneExplainZ4 + '!';
    assert.throws(() => assertTranslationsIntegrity(ROOT, mutatedRu), /Canonical SHA-256/);
  }
  console.log('  [PASS] 4. Negativni test: izmena SR, EN ili RU prevoda (1 karakter) obara proveru');

  // 5. Negative test: leading/trailing whitespace is NEVER trimmed or normalized
  {
    const leadingSpace = clonePayload(active);
    leadingSpace.translations.sr.calcBtn = ' ' + leadingSpace.translations.sr.calcBtn;
    assert.throws(() => assertTranslationsIntegrity(ROOT, leadingSpace), /Canonical SHA-256/);

    const trailingSpace = clonePayload(active);
    trailingSpace.translations.en.calcBtn = trailingSpace.translations.en.calcBtn + ' ';
    assert.throws(() => assertTranslationsIntegrity(ROOT, trailingSpace), /Canonical SHA-256/);

    // Unicode NFD decomposition of a Serbian character (č -> c + U+030C) must NOT be normalized away
    const nfdMutated = clonePayload(active);
    nfdMutated.translations.sr.calcBtn = nfdMutated.translations.sr.calcBtn.normalize('NFD');
    assert.notEqual(nfdMutated.translations.sr.calcBtn, active.translations.sr.calcBtn);
    assert.throws(() => assertTranslationsIntegrity(ROOT, nfdMutated), /Canonical SHA-256/);
  }
  console.log('  [PASS] 5. Negativni test: razmaci i Unicode forma (NFC/NFD) se ne normalizuju — svaka razlika obara proveru');

  // 6. Negative test: mutating or reordering corpBenefits MUST fail
  {
    const editedBenefit = clonePayload(active);
    editedBenefit.translations.sr.corpBenefits[2] = editedBenefit.translations.sr.corpBenefits[2] + '.';
    assert.throws(() => assertTranslationsIntegrity(ROOT, editedBenefit), /Canonical SHA-256/);

    const swappedBenefits = clonePayload(active);
    const tmp = swappedBenefits.translations.en.corpBenefits[0];
    swappedBenefits.translations.en.corpBenefits[0] = swappedBenefits.translations.en.corpBenefits[1];
    swappedBenefits.translations.en.corpBenefits[1] = tmp;
    assert.throws(() => assertTranslationsIntegrity(ROOT, swappedBenefits), /Canonical SHA-256/);
  }
  console.log(`  [PASS] 6. Negativni test: izmena ili zamena redosleda u corpBenefits (${EXPECTED_CORP_BENEFITS_COUNT} stavki) obara proveru`);

  // 7. Negative test: mutating FAQ question/answer or reordering FAQs MUST fail
  {
    const editedFaqQ = clonePayload(active);
    editedFaqQ.translations.sr.faqs[0].q = editedFaqQ.translations.sr.faqs[0].q + '?';
    assert.throws(() => assertTranslationsIntegrity(ROOT, editedFaqQ), /Canonical SHA-256/);

    const editedFaqA = clonePayload(active);
    editedFaqA.translations.ru.faqs[5].a = editedFaqA.translations.ru.faqs[5].a + ' ';
    assert.throws(() => assertTranslationsIntegrity(ROOT, editedFaqA), /Canonical SHA-256/);

    const swappedFaqs = clonePayload(active);
    const tmp = swappedFaqs.translations.en.faqs[0];
    swappedFaqs.translations.en.faqs[0] = swappedFaqs.translations.en.faqs[1];
    swappedFaqs.translations.en.faqs[1] = tmp;
    assert.throws(() => assertTranslationsIntegrity(ROOT, swappedFaqs), /Canonical SHA-256/);
  }
  console.log(`  [PASS] 7. Negativni test: izmena q/a ili zamena redosleda u faqs (${EXPECTED_FAQS_COUNT} stavki) obara proveru`);

  // 8. Negative test: adding or removing a translation key MUST fail
  {
    const addedKey = clonePayload(active);
    (addedKey.translations.sr as unknown as Record<string, unknown>).extraInjectedKey = 'injected';
    assert.throws(() => assertTranslationsIntegrity(ROOT, addedKey));

    const removedKey = clonePayload(active);
    delete (removedKey.translations.en as unknown as Record<string, unknown>).whyTitle;
    assert.throws(() => assertTranslationsIntegrity(ROOT, removedKey));
  }
  console.log(`  [PASS] 8. Negativni test: dodavanje ili brisanje ključa (očekivano ${EXPECTED_KEYS_PER_LANG}) obara proveru`);

  // 9. Hardened canonicalizer rejects invalid/non-JSON-safe inputs (fail-closed)
  {
    assert.throws(() => canonicalizeJsonValue(undefined), /unsupported type "undefined"/);
    assert.throws(() => canonicalizeJsonValue({ a: undefined }), /rejected undefined value/);
    assert.throws(() => canonicalizeJsonValue(Number.NaN), /non-finite number/);
    assert.throws(() => canonicalizeJsonValue(Number.POSITIVE_INFINITY), /non-finite number/);
    assert.throws(() => canonicalizeJsonValue(Number.NEGATIVE_INFINITY), /non-finite number/);
    assert.throws(() => canonicalizeJsonValue(() => 'x'), /unsupported type "function"/);
    assert.throws(() => canonicalizeJsonValue(Symbol('s')), /unsupported type "symbol"/);
    assert.throws(() => canonicalizeJsonValue(42n), /unsupported type "bigint"/);

    // Sparse array
    const sparse: unknown[] = [];
    sparse[0] = 'ok';
    sparse[2] = 'hole-at-1';
    assert.throws(() => canonicalizeJsonValue(sparse), /sparse/);

    // Array with extra attached property
    const weirdArr: unknown[] = ['a'];
    (weirdArr as unknown as Record<string, unknown>).extra = 1;
    assert.throws(() => canonicalizeJsonValue(weirdArr), /non-dense array/);

    // Non-plain objects
    assert.throws(() => canonicalizeJsonValue(new Date()), /non-plain object \(Date\)/);
    assert.throws(() => canonicalizeJsonValue(/abc/), /non-plain object \(RegExp\)/);
    assert.throws(() => canonicalizeJsonValue(new Map()), /non-plain object \(Map\)/);
    assert.throws(() => canonicalizeJsonValue(new Set()), /non-plain object \(Set\)/);
    class CustomBox {
      a = 1;
    }
    assert.throws(() => canonicalizeJsonValue(new CustomBox()), /non-plain object \(CustomBox\)/);

    // Symbol own key on plain object
    const withSym: Record<PropertyKey, unknown> = { a: 1 };
    withSym[Symbol('hidden')] = 'secret';
    assert.throws(() => canonicalizeJsonValue(withSym), /symbol property/);

    // Circular reference
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    assert.throws(() => canonicalizeJsonValue(cyclic), /circular reference/);
  }
  console.log('  [PASS] 9. Zaštita kanonizatora: odbacuje undefined, NaN, Infinity, function, symbol, bigint, sparse nizove, ne-plain objekte i cikluse');

  // 10. Status reformatted-verified is unreachable when canonical check fails
  {
    const bad = clonePayload(active);
    bad.contacts.EMAIL_ADDRESS = 'tampered@example.com';
    let returned: unknown = null;
    assert.throws(() => {
      returned = assertTranslationsIntegrity(ROOT, bad);
    }, /Canonical SHA-256/);
    assert.equal(returned, null, 'assertTranslationsIntegrity must throw and never return reformatted-verified on tampered content');
  }
  console.log('  [PASS] 10. Status reformatted-verified nemoguće je dobiti ako kanonska provera ne uspe');

  // 11. All 3 audited provenances are accepted and strictly distinguished
  {
    const histRes = assertTranslationsIntegrity(ROOT, active, HISTORICAL_ORIGINAL_TRANSLATIONS_FILE_SHA256);
    assert.equal(histRes.fileProvenance, 'historical-original');

    const reconRes = assertTranslationsIntegrity(ROOT, active, RECONSTRUCTED_TRANSLATIONS_FILE_SHA256);
    assert.equal(reconRes.fileProvenance, 'reconstructed-verified');

    const refmtRes = assertTranslationsIntegrity(ROOT, active, REFORMATTED_VERIFIED_TRANSLATIONS_FILE_SHA256);
    assert.equal(refmtRes.fileProvenance, 'reformatted-verified');

    const ownerRes = assertTranslationsIntegrity(ROOT, active, OWNER_UPDATED_TRANSLATIONS_FILE_SHA256);
    assert.equal(ownerRes.fileProvenance, 'owner-updated');

    const owner11kRes = assertTranslationsIntegrity(
      ROOT,
      active,
      PRICING_11K_UPDATED_TRANSLATIONS_FILE_SHA256
    );
    assert.equal(owner11kRes.fileProvenance, 'owner-updated-11k');

    assert.equal(Object.keys(KNOWN_VERIFIED_TRANSLATIONS_FILE_PROVENANCE).length, 5);
  }
  console.log('  [PASS] 11. Svih 5 legitimnih statusa (historical-original, reconstructed-verified, reformatted-verified, owner-updated, owner-updated-11k) jasno se razlikuju');

  // 12. Negative fail-closed test: arbitrary or unknown file SHA-256 MUST be rejected even if canonical content is valid
  {
    const unknownValidHex = '0'.repeat(64);
    const anotherUnknownHex = 'deadbeef'.repeat(8);
    assert.throws(
      () => assertTranslationsIntegrity(ROOT, active, unknownValidHex),
      /Unregistered\/unknown src\/data\/translations\.ts file SHA-256/
    );
    assert.throws(
      () => assertTranslationsIntegrity(ROOT, active, anotherUnknownHex),
      /Unregistered\/unknown src\/data\/translations\.ts file SHA-256/
    );
    assert.throws(
      () => resolveVerifiedTranslationsFileProvenance('not-a-sha256'),
      /Invalid src\/data\/translations\.ts file SHA-256 format/
    );
    assert.throws(
      () => resolveVerifiedTranslationsFileProvenance(''),
      /Invalid src\/data\/translations\.ts file SHA-256 format/
    );
    // Prototype-pollution style keys must also be rejected
    assert.throws(
      () => resolveVerifiedTranslationsFileProvenance('toString'),
      /Invalid src\/data\/translations\.ts file SHA-256 format/
    );
  }
  console.log('  [PASS] 12. Fail-closed zaštita: proizvoljan ili nepoznat file SHA-256 uvek se odbija čak i uz validan kanonski sadržaj');

  console.log('\nALL ZADATAK 11E.3 + 11H CANONICAL TRANSLATIONS INTEGRITY TESTS PASSED (12/12)!');
}

runTests();
