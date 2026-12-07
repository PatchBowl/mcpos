/**
 * AES-256-GCM through WebCrypto. Every value gets a fresh 96-bit IV, and the
 * slot it belongs to (server id and key name) is bound in as additional data,
 * so a ciphertext copied into another slot fails to decrypt.
 */

export const KEY_BYTES = 32;
const IV_BYTES = 12;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export async function importKey(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.byteLength !== KEY_BYTES) {
    throw new Error(`master key must be ${KEY_BYTES} bytes, got ${raw.byteLength}`);
  }
  return crypto.subtle.importKey("raw", new Uint8Array(raw), { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export function generateRawKey(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(KEY_BYTES));
}

export interface Sealed {
  ciphertext: Uint8Array;
  iv: Uint8Array;
}

export async function seal(key: CryptoKey, plaintext: string, aad: string): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(aad) },
    key,
    encoder.encode(plaintext),
  );
  return { ciphertext: new Uint8Array(ciphertext), iv };
}

export async function open(key: CryptoKey, sealed: Sealed, aad: string): Promise<string> {
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: new Uint8Array(sealed.iv), additionalData: encoder.encode(aad) },
    key,
    new Uint8Array(sealed.ciphertext),
  );
  return decoder.decode(plaintext);
}

/** Accepts a key as 64 hex characters or as base64 / base64url of 32 bytes. */
export function decodeKey(text: string): Uint8Array {
  const value = text.trim();
  if (/^[0-9a-fA-F]{64}$/.test(value)) return Uint8Array.from(Buffer.from(value, "hex"));
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) {
    const bytes = Uint8Array.from(Buffer.from(value, "base64"));
    if (bytes.byteLength === KEY_BYTES) return bytes;
  }
  throw new Error(
    "MCPOS_MASTER_KEY must be 32 random bytes, as base64 or 64 hex characters. Generate one with: mcpos secrets generate-key",
  );
}

export function encodeKey(raw: Uint8Array): string {
  return Buffer.from(raw).toString("base64");
}
