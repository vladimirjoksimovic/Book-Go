/**
 * Book&Go — Cloudflare Workers `iconv-lite` Compatibility Adapter (ZADATAK 11P.9)
 *
 * Why this exists:
 * `express@4` -> `body-parser@1.20.x` -> `raw-body@2.5.x` depends on `iconv-lite@0.4.24`.
 * `iconv-lite@0.4.24/package.json` maps `./lib/streams` and `./lib/extend-node` to `false`
 * under its `"browser"` field. Wrangler's esbuild bundler honors `"browser": false` and stubs
 * those modules to `{}`. At runtime inside `workerd` with `nodejs_compat`, `process.versions.node`
 * is truthy, causing `iconv-lite/lib/index.js` to invoke `require("./streams")(iconv)` on `{}`
 * and crash with `TypeError: require_streams(...) is not a function`.
 *
 * This isolated Cloudflare-only alias replaces `iconv-lite` exclusively inside Wrangler bundles
 * using `workerd`'s native WHATWG `TextDecoder` / `TextEncoder` + `Buffer` APIs while preserving
 * `raw-body` and `body-parser` charset validation and streaming decoder semantics.
 */
import { Buffer } from 'node:buffer';

export interface IconvDecoder {
  write(buf: Uint8Array | Buffer): string;
  end(): string | undefined;
}

export interface IconvEncoder {
  write(str: string): Buffer;
  end(): Buffer | undefined;
}

export interface IconvOptions {
  stripBOM?: boolean;
  addBOM?: boolean;
}

const CANONICAL_TO_TEXT_DECODER_LABEL: Record<string, string> = {
  utf8: 'utf-8',
  utf16le: 'utf-16le',
  ucs2: 'utf-16le',
  utf16be: 'utf-16be',
  utf16: 'utf-16le',
  ascii: 'windows-1252',
  usascii: 'windows-1252',
  latin1: 'windows-1252',
  iso88591: 'windows-1252',
  binary: 'windows-1252',
  cp1252: 'windows-1252',
  windows1252: 'windows-1252',
  win1252: 'windows-1252',
  iso88592: 'iso-8859-2',
  latin2: 'iso-8859-2',
  iso88595: 'iso-8859-5',
  cp1250: 'windows-1250',
  windows1250: 'windows-1250',
  win1250: 'windows-1250',
  cp1251: 'windows-1251',
  windows1251: 'windows-1251',
  win1251: 'windows-1251',
  koi8r: 'koi8-r',
};

function canonicalizeEncoding(encoding: string): string {
  return String(encoding || '')
    .trim()
    .toLowerCase()
    .replace(/:\d{4}$|[^0-9a-z]/g, '');
}

function resolveTextDecoderLabel(encoding: string): string {
  const canonical = canonicalizeEncoding(encoding);
  if (!canonical) {
    throw new Error(`Encoding not recognized: '${encoding}' (searched as: '${canonical}')`);
  }

  const mapped = CANONICAL_TO_TEXT_DECODER_LABEL[canonical];
  if (mapped) return mapped;

  try {
    // Validate against workerd's native ICU TextDecoder registry
    const td = new TextDecoder(String(encoding).trim());
    return td.encoding;
  } catch {
    throw new Error(`Encoding not recognized: '${encoding}' (searched as: '${canonical}')`);
  }
}

export function encodingExists(encoding: string): boolean {
  try {
    resolveTextDecoderLabel(encoding);
    return true;
  } catch {
    return false;
  }
}

export function getDecoder(encoding: string, options?: IconvOptions): IconvDecoder {
  const canonical = canonicalizeEncoding(encoding);
  const label = resolveTextDecoderLabel(encoding);
  const ignoreBOM = options?.stripBOM === false;

  // Handle UTF-16 BOM auto-detection if caller specified generic "utf-16"
  if (canonical === 'utf16') {
    let activeDecoder: TextDecoder | null = null;
    return {
      write(buf: Uint8Array | Buffer): string {
        const bytes = buf instanceof Uint8Array ? buf : Buffer.from(buf);
        if (!activeDecoder) {
          const isBeBom = bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff;
          activeDecoder = new TextDecoder(isBeBom ? 'utf-16be' : 'utf-16le', {
            fatal: false,
            ignoreBOM,
          });
        }
        return activeDecoder.decode(bytes, { stream: true });
      },
      end(): string | undefined {
        if (!activeDecoder) return undefined;
        const tail = activeDecoder.decode();
        return tail || undefined;
      },
    };
  }

  const td = new TextDecoder(label, { fatal: false, ignoreBOM });
  return {
    write(buf: Uint8Array | Buffer): string {
      const bytes = buf instanceof Uint8Array ? buf : Buffer.from(buf);
      return td.decode(bytes, { stream: true });
    },
    end(): string | undefined {
      const tail = td.decode();
      return tail || undefined;
    },
  };
}

export function decode(
  buf: Uint8Array | Buffer | string,
  encoding: string,
  options?: IconvOptions
): string {
  const bytes =
    typeof buf === 'string'
      ? Buffer.from(buf, 'latin1')
      : buf instanceof Uint8Array
        ? buf
        : Buffer.from(buf);
  const decoder = getDecoder(encoding, options);
  const res = decoder.write(bytes);
  const trail = decoder.end();
  return trail ? res + trail : res;
}

export function getEncoder(encoding: string, options?: IconvOptions): IconvEncoder {
  const canonical = canonicalizeEncoding(encoding);
  resolveTextDecoderLabel(encoding);
  let bomWritten = !options?.addBOM;

  return {
    write(str: string): Buffer {
      const text = String(str ?? '');
      let body: Buffer;
      if (canonical === 'utf8') {
        body = Buffer.from(text, 'utf8');
        if (!bomWritten) {
          bomWritten = true;
          return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]);
        }
        return body;
      }
      if (canonical === 'utf16le' || canonical === 'ucs2' || canonical === 'utf16') {
        body = Buffer.from(text, 'utf16le');
        if (!bomWritten) {
          bomWritten = true;
          return Buffer.concat([Buffer.from([0xff, 0xfe]), body]);
        }
        return body;
      }
      if (canonical === 'utf16be') {
        body = Buffer.from(text, 'utf16le');
        body.swap16();
        if (!bomWritten) {
          bomWritten = true;
          return Buffer.concat([Buffer.from([0xfe, 0xff]), body]);
        }
        return body;
      }
      if (canonical === 'ascii' || canonical === 'usascii' || canonical === 'latin1' || canonical === 'iso88591' || canonical === 'binary') {
        return Buffer.from(text, 'latin1');
      }
      return Buffer.from(text, 'utf8');
    },
    end(): Buffer | undefined {
      return undefined;
    },
  };
}

export function encode(str: string, encoding: string, options?: IconvOptions): Buffer {
  const encoder = getEncoder(encoding, options);
  const res = encoder.write(str);
  const trail = encoder.end();
  return trail && trail.length > 0 ? Buffer.concat([res, trail]) : res;
}

export const toEncoding = encode;
export const fromEncoding = decode;
export const supportsStreams = false;
export const defaultCharUnicode = '\uFFFD';
export const defaultCharSingleByte = '?';

const iconvCompat = {
  encodingExists,
  getDecoder,
  decode,
  getEncoder,
  encode,
  toEncoding,
  fromEncoding,
  supportsStreams,
  defaultCharUnicode,
  defaultCharSingleByte,
};

export default iconvCompat;
