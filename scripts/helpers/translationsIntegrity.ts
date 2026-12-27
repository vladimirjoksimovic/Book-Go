import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  EMAIL_ADDRESS,
  FACEBOOK_URL,
  GOOGLE_REVIEWS_URL,
  INSTAGRAM_URL,
  PHONE_DISPLAY,
  PHONE_E164,
  TRANSLATIONS,
  type Lang,
  type TranslationDict,
} from '../../src/data/translations.ts';

/**
 * Historical byte-for-byte SHA-256 of the original src/data/translations.ts file
 * prior to the preview container restart incident.
 */
export const HISTORICAL_ORIGINAL_TRANSLATIONS_FILE_SHA256 =
  'c19e958e6461d35880bec3d95c9ad0ef14d3a9aadd4d31915f19fa3cb2db4884';

/**
 * Byte-for-byte SHA-256 of the reconstructed src/data/translations.ts file
 * restored during Task 11E from dist-server/server.mjs with 100% identical runtime data.
 */
export const RECONSTRUCTED_TRANSLATIONS_FILE_SHA256 =
  '978ce42c46ec87013c4632b89f14caa2c1f77b101f33b8d2fe0e3862c3706e88';

/**
 * Byte-for-byte SHA-256 of the reformatted & canonically verified src/data/translations.ts
 * restored during Task 11G from dist-server/server.mjs with explicit TypeScript interfaces
 * and 100% identical runtime data.
 */
export const REFORMATTED_VERIFIED_TRANSLATIONS_FILE_SHA256 =
  'b19af6b484160ce760069e663d4f18945a7d0b946785d6bb45d6a4b8c1ac8d92';

/**
 * Byte-for-byte SHA-256 of the owner-approved src/data/translations.ts update
 * (call center 07-24h, card payment removed, van FAQ expanded, advance-booking FAQ added first).
 */
export const OWNER_UPDATED_TRANSLATIONS_FILE_SHA256 =
  '28374d6503a2f2127b032387ce43db67b89edcd31993a51a45abbff9afc3dd40';

/**
 * Byte-for-byte SHA-256 of the Task 11K owner-approved src/data/translations.ts update
 * (new zone boundaries 25/28/32 km and >32 km extra-km threshold across SR/EN/RU).
 */
export const PRICING_11K_UPDATED_TRANSLATIONS_FILE_SHA256 =
  'd25ebe744b901a300d0ff688f1353b163f3f3eba3afa869c53f6c71ad1274cee';

/**
 * Expected deterministic canonical SHA-256 over all 6 contact constants and the
 * complete TRANSLATIONS object (sr, en, ru).
 */
export const EXPECTED_CANONICAL_TRANSLATIONS_CONTENT_SHA256 =
  '09712bcf0ccd266e241f0e5cbe4d684af19fee157580ca5f3423ebf4f93cf866';

export const EXPECTED_CONTACT_KEYS = [
  'EMAIL_ADDRESS',
  'FACEBOOK_URL',
  'GOOGLE_REVIEWS_URL',
  'INSTAGRAM_URL',
  'PHONE_DISPLAY',
  'PHONE_E164',
] as const;

export const EXPECTED_LANGS: readonly Lang[] = ['en', 'ru', 'sr'] as const;
export const EXPECTED_KEYS_PER_LANG = 205;
export const EXPECTED_CORP_BENEFITS_COUNT = 6;
export const EXPECTED_FAQS_COUNT = 7;

export type TranslationsFileProvenance =
  | 'historical-original'
  | 'reconstructed-verified'
  | 'reformatted-verified'
  | 'owner-updated'
  | 'owner-updated-11k';

/**
 * Explicit fail-closed allowlist of audited src/data/translations.ts file SHA-256 hashes.
 * Unknown or arbitrary file hashes are strictly rejected even if canonical content matches.
 */
export const KNOWN_VERIFIED_TRANSLATIONS_FILE_PROVENANCE: Readonly<
  Record<string, TranslationsFileProvenance>
> = Object.freeze({
  [HISTORICAL_ORIGINAL_TRANSLATIONS_FILE_SHA256]: 'historical-original',
  [RECONSTRUCTED_TRANSLATIONS_FILE_SHA256]: 'reconstructed-verified',
  [REFORMATTED_VERIFIED_TRANSLATIONS_FILE_SHA256]: 'reformatted-verified',
  [OWNER_UPDATED_TRANSLATIONS_FILE_SHA256]: 'owner-updated',
  [PRICING_11K_UPDATED_TRANSLATIONS_FILE_SHA256]: 'owner-updated-11k',
});

export interface TranslationsIntegrityContacts {
  PHONE_E164: string;
  PHONE_DISPLAY: string;
  EMAIL_ADDRESS: string;
  FACEBOOK_URL: string;
  INSTAGRAM_URL: string;
  GOOGLE_REVIEWS_URL: string;
}

export interface TranslationsIntegrityPayload {
  contacts: TranslationsIntegrityContacts;
  translations: Record<Lang, TranslationDict>;
}

export interface TranslationsIntegrityResult {
  canonicalSha256: string;
  fileSha256: string;
  fileProvenance: TranslationsFileProvenance;
  historicalOriginalFileSha256: string;
  reconstructedFileSha256: string;
  reformattedVerifiedFileSha256: string;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Strict, fail-closed deterministic JSON canonicalizer:
 * - Rejects undefined, NaN, Infinity, -Infinity, function, symbol, bigint.
 * - Rejects sparse arrays and arrays with unexpected own properties.
 * - Rejects non-plain objects (Date, RegExp, Map, Set, class instances, boxed primitives, etc.).
 * - Rejects objects with symbol own keys so nothing is silently omitted.
 * - Preserves exact array element order.
 * - Sorts object keys deterministically by UTF-16 code units (never localeCompare).
 * - Preserves all strings verbatim without trimming or Unicode normalization.
 */
export function canonicalizeJsonValue(
  value: unknown,
  fieldPath = '$',
  seen: Set<object> = new Set()
): string {
  if (value === null) {
    return 'null';
  }

  const valueType = typeof value;
  if (valueType === 'string' || valueType === 'boolean') {
    return JSON.stringify(value);
  }
  if (valueType === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Canonicalization rejected non-finite number at ${fieldPath}`);
    }
    return JSON.stringify(value);
  }
  if (valueType !== 'object') {
    throw new Error(`Canonicalization rejected unsupported type "${valueType}" at ${fieldPath}`);
  }

  const obj = value as object;
  if (seen.has(obj)) {
    throw new Error(`Canonicalization rejected circular reference at ${fieldPath}`);
  }

  if (Object.getOwnPropertySymbols(obj).length > 0) {
    throw new Error(`Canonicalization rejected symbol property at ${fieldPath}`);
  }

  if (Array.isArray(obj)) {
    seen.add(obj);
    try {
      const ownKeys = Object.keys(obj);
      if (ownKeys.length !== obj.length) {
        throw new Error(
          `Canonicalization rejected sparse or non-dense array at ${fieldPath} (length=${obj.length}, ownKeys=${ownKeys.length})`
        );
      }
      const parts: string[] = new Array(obj.length);
      for (let i = 0; i < obj.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(obj, i)) {
          throw new Error(`Canonicalization rejected sparse array hole at ${fieldPath}[${i}]`);
        }
        parts[i] = canonicalizeJsonValue(obj[i], `${fieldPath}[${i}]`, seen);
      }
      return '[' + parts.join(',') + ']';
    } finally {
      seen.delete(obj);
    }
  }

  if (!isPlainObject(obj)) {
    const ctorName = (obj as { constructor?: { name?: string } }).constructor?.name ?? 'Unknown';
    throw new Error(`Canonicalization rejected non-plain object (${ctorName}) at ${fieldPath}`);
  }

  seen.add(obj);
  try {
    const record = obj as Record<string, unknown>;
    const keys = Object.keys(record).sort(compareCodeUnits);
    const entries: string[] = new Array(keys.length);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const propVal = record[key];
      if (propVal === undefined) {
        throw new Error(`Canonicalization rejected undefined value at ${fieldPath}.${key}`);
      }
      entries[i] = `${JSON.stringify(key)}:${canonicalizeJsonValue(propVal, `${fieldPath}.${key}`, seen)}`;
    }
    return '{' + entries.join(',') + '}';
  } finally {
    seen.delete(obj);
  }
}

export function getActiveTranslationsPayload(): TranslationsIntegrityPayload {
  return {
    contacts: {
      PHONE_E164,
      PHONE_DISPLAY,
      EMAIL_ADDRESS,
      FACEBOOK_URL,
      INSTAGRAM_URL,
      GOOGLE_REVIEWS_URL,
    },
    translations: TRANSLATIONS,
  };
}

export function computeCanonicalTranslationsSha256(
  payload: TranslationsIntegrityPayload
): string {
  const canonicalJson = canonicalizeJsonValue(payload, '$');
  return crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex');
}

export function computeTranslationsFileSha256(rootDir: string): string {
  const filePath = path.join(rootDir, 'src/data/translations.ts');
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function assertTranslationsStructure(payload: TranslationsIntegrityPayload): void {
  assert.ok(payload && typeof payload === 'object', 'Translations payload must be an object');
  assert.ok(payload.contacts && typeof payload.contacts === 'object', 'Contacts object is required');
  assert.ok(
    payload.translations && typeof payload.translations === 'object',
    'Translations map is required'
  );

  const contactKeys = Object.keys(payload.contacts).sort(compareCodeUnits);
  assert.deepEqual(
    contactKeys,
    [...EXPECTED_CONTACT_KEYS],
    'Contacts must contain exactly the 6 expected contact constants'
  );
  for (const key of EXPECTED_CONTACT_KEYS) {
    const val = payload.contacts[key];
    assert.equal(typeof val, 'string', `Contact constant ${key} must be a string`);
    assert.ok(val.length > 0, `Contact constant ${key} must not be empty`);
  }

  const langKeys = Object.keys(payload.translations).sort(compareCodeUnits);
  assert.deepEqual(langKeys, [...EXPECTED_LANGS], 'Translations must contain exactly en, ru, sr');

  const referenceKeys = Object.keys(payload.translations.sr).sort(compareCodeUnits);
  assert.equal(
    referenceKeys.length,
    EXPECTED_KEYS_PER_LANG,
    `Expected exactly ${EXPECTED_KEYS_PER_LANG} keys in sr translations`
  );

  for (const lang of EXPECTED_LANGS) {
    const dict = payload.translations[lang] as unknown as Record<string, unknown>;
    const dictKeys = Object.keys(dict).sort(compareCodeUnits);
    assert.deepEqual(dictKeys, referenceKeys, `Language ${lang} key set must match sr exactly`);

    const benefits = dict.corpBenefits;
    assert.ok(Array.isArray(benefits), `${lang}.corpBenefits must be an array`);
    assert.equal(
      benefits.length,
      EXPECTED_CORP_BENEFITS_COUNT,
      `${lang}.corpBenefits must contain exactly ${EXPECTED_CORP_BENEFITS_COUNT} items`
    );
    for (let i = 0; i < benefits.length; i++) {
      assert.equal(typeof benefits[i], 'string', `${lang}.corpBenefits[${i}] must be a string`);
      assert.ok((benefits[i] as string).length > 0, `${lang}.corpBenefits[${i}] must not be empty`);
    }

    const faqs = dict.faqs;
    assert.ok(Array.isArray(faqs), `${lang}.faqs must be an array`);
    assert.equal(
      faqs.length,
      EXPECTED_FAQS_COUNT,
      `${lang}.faqs must contain exactly ${EXPECTED_FAQS_COUNT} items`
    );
    for (let i = 0; i < faqs.length; i++) {
      const faq = faqs[i] as Record<string, unknown>;
      assert.ok(faq && typeof faq === 'object', `${lang}.faqs[${i}] must be an object`);
      assert.equal(typeof faq.q, 'string', `${lang}.faqs[${i}].q must be a string`);
      assert.equal(typeof faq.a, 'string', `${lang}.faqs[${i}].a must be a string`);
      assert.ok((faq.q as string).length > 0, `${lang}.faqs[${i}].q must not be empty`);
      assert.ok((faq.a as string).length > 0, `${lang}.faqs[${i}].a must not be empty`);
    }

    for (const key of dictKeys) {
      if (key === 'corpBenefits' || key === 'faqs') continue;
      const val = dict[key];
      assert.equal(typeof val, 'string', `${lang}.${key} must be a string`);
      assert.ok((val as string).length > 0, `${lang}.${key} must not be empty`);
    }
  }
}

/**
 * Resolves the audited provenance for a src/data/translations.ts file SHA-256.
 * Fails closed for any arbitrary, unknown, or unregistered file SHA-256.
 */
export function resolveVerifiedTranslationsFileProvenance(
  fileSha256: string
): TranslationsFileProvenance {
  if (typeof fileSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(fileSha256)) {
    throw new Error(
      `Invalid src/data/translations.ts file SHA-256 format: ${String(fileSha256)}`
    );
  }
  if (!Object.prototype.hasOwnProperty.call(KNOWN_VERIFIED_TRANSLATIONS_FILE_PROVENANCE, fileSha256)) {
    throw new Error(
      `Unregistered/unknown src/data/translations.ts file SHA-256 (${fileSha256}). ` +
        `Expected one of the audited verified hashes: historical-original=${HISTORICAL_ORIGINAL_TRANSLATIONS_FILE_SHA256}, ` +
        `reconstructed-verified=${RECONSTRUCTED_TRANSLATIONS_FILE_SHA256}, ` +
        `reformatted-verified=${REFORMATTED_VERIFIED_TRANSLATIONS_FILE_SHA256}, ` +
        `owner-updated=${OWNER_UPDATED_TRANSLATIONS_FILE_SHA256}, ` +
        `owner-updated-11k=${PRICING_11K_UPDATED_TRANSLATIONS_FILE_SHA256}.`
    );
  }
  return KNOWN_VERIFIED_TRANSLATIONS_FILE_PROVENANCE[fileSha256];
}

/**
 * Verifies canonical content integrity of src/data/translations.ts (all 6 contact
 * constants + complete SR/EN/RU TRANSLATIONS) AND enforces that the raw file SHA-256
 * matches one of the explicitly audited provenance entries without hiding differences
 * from the historical original hash.
 *
 * Neither tampered content nor arbitrary/unregistered file hashes are ever accepted.
 */
export function assertTranslationsIntegrity(
  rootDir: string,
  payload: TranslationsIntegrityPayload = getActiveTranslationsPayload(),
  fileSha256Override?: string
): TranslationsIntegrityResult {
  assertTranslationsStructure(payload);

  const canonicalSha256 = computeCanonicalTranslationsSha256(payload);
  assert.equal(
    canonicalSha256,
    EXPECTED_CANONICAL_TRANSLATIONS_CONTENT_SHA256,
    'Canonical SHA-256 of src/data/translations.ts content MUST remain unchanged'
  );

  // Only reached once canonical content integrity has strictly passed.
  const fileSha256 = fileSha256Override ?? computeTranslationsFileSha256(rootDir);
  const fileProvenance = resolveVerifiedTranslationsFileProvenance(fileSha256);

  return {
    canonicalSha256,
    fileSha256,
    fileProvenance,
    historicalOriginalFileSha256: HISTORICAL_ORIGINAL_TRANSLATIONS_FILE_SHA256,
    reconstructedFileSha256: RECONSTRUCTED_TRANSLATIONS_FILE_SHA256,
    reformattedVerifiedFileSha256: REFORMATTED_VERIFIED_TRANSLATIONS_FILE_SHA256,
  };
}

export function formatTranslationsIntegritySummary(result: TranslationsIntegrityResult): string {
  return (
    `canonicalSha256=${result.canonicalSha256}, ` +
    `fileSha256=${result.fileSha256}, ` +
    `provenance=${result.fileProvenance} ` +
    `(historicalOriginal=${result.historicalOriginalFileSha256})`
  );
}
