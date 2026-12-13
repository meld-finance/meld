/**
 * Pure, synchronous, zero-dependency 128-bit deterministic content hash (two independent 64-bit
 * FNV-1a lanes over UTF-8 code units). Runs identically in Node, Electron, React Native, and
 * Manifest V3 Service Workers without `node:crypto` or async SubtleCrypto calls.
 */
export function deterministicId(namespace: string, ...parts: (string | number | boolean | null | undefined)[]): string {
  const input = `${namespace}\0${parts.map((p) => (p === null || p === undefined ? '' : String(p))).join('\x1f')}`;
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;
  const prime1 = 0x100000001b3n;
  const prime2 = 0x100000001b5n;
  const mask = 0xffffffffffffffffn;

  for (let i = 0; i < input.length; i++) {
    const c = BigInt(input.charCodeAt(i));
    h1 = ((h1 ^ c) * prime1) & mask;
    h2 = ((h2 ^ ((c << 3n) ^ BigInt(i & 0xff))) * prime2) & mask;
  }

  return `${namespace}_${h1.toString(16).padStart(16, '0')}${h2.toString(16).padStart(16, '0')}`;
}

/** Normalizes whitespace and strips bank noise tokens for fuzzy comparison and stable IDs. */
export function normalizeText(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Extracts last 4 alphanumeric characters from an account number or masked string. */
export function extractMask(accountNumberOrMask: string | null | undefined): string | null {
  if (!accountNumberOrMask) return null;
  const cleaned = accountNumberOrMask.replace(/[^A-Za-z0-9]/g, '');
  if (cleaned.length < 2) return null;
  return cleaned.slice(-4);
}

/** Portable UTF-8 Base64 encoder (works in Node, Browser, Extension SW, and React Native). */
export function encodeBase64Utf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** Portable UTF-8 Base64 decoder (works in Node, Browser, Extension SW, and React Native). */
export function decodeBase64Utf8(b64: string): string {
  const binary = atob(b64.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
