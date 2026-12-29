import type { EncryptedVaultEnvelope, SyncVaultPayload } from './types.js';

function getCrypto(): Crypto {
  if (typeof globalThis.crypto === 'undefined' || !globalThis.crypto.subtle) {
    throw new Error('Web Crypto API is unavailable in this environment.');
  }
  return globalThis.crypto;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  if (typeof atob === 'function') {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(padded, 'base64'));
}

export function generateSyncCredentials(): { syncId: string; secretKey: string } {
  const c = getCrypto();
  const idBytes = new Uint8Array(12);
  const keyBytes = new Uint8Array(32); // 256-bit AES-GCM key
  c.getRandomValues(idBytes);
  c.getRandomValues(keyBytes);
  return {
    syncId: bytesToBase64Url(idBytes),
    secretKey: bytesToBase64Url(keyBytes),
  };
}

async function importAesKey(secretKeyBase64Url: string): Promise<CryptoKey> {
  const c = getCrypto();
  const raw = base64UrlToBytes(secretKeyBase64Url);
  if (raw.length !== 32) {
    throw new Error('Invalid E2EE secret key length (expected 32 bytes).');
  }
  return c.subtle.importKey('raw', raw as BufferSource, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

/**
 * Encrypts a SyncVaultPayload locally with AES-256-GCM before sending to sync-server.
 * The server only ever sees opaque ciphertext and never receives `secretKey`.
 */
export async function encryptVaultPayload(
  payload: SyncVaultPayload,
  secretKeyBase64Url: string,
  version = 1
): Promise<EncryptedVaultEnvelope> {
  const c = getCrypto();
  const key = await importAesKey(secretKeyBase64Url);
  const iv = new Uint8Array(12);
  c.getRandomValues(iv);

  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const encrypted = await c.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);

  return {
    version,
    alg: 'AES-256-GCM',
    iv: bytesToBase64Url(iv),
    ciphertext: bytesToBase64Url(new Uint8Array(encrypted)),
    updatedAt: payload.exportedAt || new Date().toISOString(),
  };
}

export async function decryptVaultPayload(
  envelope: EncryptedVaultEnvelope,
  secretKeyBase64Url: string
): Promise<SyncVaultPayload> {
  if (envelope.alg !== 'AES-256-GCM') {
    throw new Error(`Unsupported vault encryption algorithm: ${envelope.alg}`);
  }
  const c = getCrypto();
  const key = await importAesKey(secretKeyBase64Url);
  const iv = base64UrlToBytes(envelope.iv);
  const ciphertext = base64UrlToBytes(envelope.ciphertext);

  const decrypted = await c.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    ciphertext as BufferSource
  );
  const json = new TextDecoder().decode(decrypted);
  return JSON.parse(json) as SyncVaultPayload;
}

/**
 * Builds a mobile PWA pairing URL where the E2EE secret key stays strictly in the
 * URL `#hash` fragment (never transmitted to the HTTP server in request logs).
 */
export function buildPairingUrl(
  serverBaseUrl: string,
  syncId: string,
  secretKey: string
): string {
  const cleanBase = serverBaseUrl.replace(/\/+$/, '');
  return `${cleanBase}/#sync=${encodeURIComponent(syncId)}.${encodeURIComponent(secretKey)}`;
}

export function parsePairingHash(
  hashOrUrl: string
): { syncId: string; secretKey: string; serverUrl?: string } | null {
  try {
    let hash = hashOrUrl;
    let serverUrl: string | undefined;
    if (/^https?:\/\//i.test(hashOrUrl)) {
      const parsed = new URL(hashOrUrl);
      hash = parsed.hash;
      serverUrl = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    }
    const match = hash.match(/sync=([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)/);
    if (!match) return null;
    const [, syncId, secretKey] = match;
    if (syncId.length < 8 || base64UrlToBytes(secretKey).length !== 32) return null;
    return { syncId, secretKey, serverUrl };
  } catch {
    return null;
  }
}
