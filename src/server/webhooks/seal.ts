import {fromBase64Url, toBase64Url, randomBytes} from '../../platform/auth/encoding';
import {config} from '../../platform/config';

/**
 * A webhook's signing secret is kept locked: `v1.<iv>.<ciphertext>`, AES-256-GCM, under a key made from the site's own
 * `JWT_SECRET` for this alone. Somebody with only a copy of the database can't sign as this site. Another `JWT_SECRET` can't
 * open it: that webhook fails with `no_secret` until its owner makes a new one ("New secret").
 *
 * The ones saved before this was here are plain `whsec_…`: they work as they did, and are locked the next time one is used.
 */
const text = new TextEncoder();
const ABOUT = text.encode('webhook-secret');

async function sealKey(): Promise<CryptoKey> {
  const site = await crypto.subtle.importKey('raw', text.encode(config.jwtSecret ?? ''), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return crypto.subtle.importKey('raw', await crypto.subtle.sign('HMAC', site, ABOUT), {name: 'AES-GCM'}, false, ['encrypt', 'decrypt']);
}

export const isPlain = (stored: string): boolean => stored.startsWith('whsec_');

/** Its last 4 characters (before the base64 padding), so the owner can tell which it is. */
export const hintOf = (secret: string): string => secret.replace(/=+$/, '').slice(-4);

/** What to store. A site without a `JWT_SECRET` (nobody can sign in to one) keeps it as it is. */
export async function lockSecret(secret: string): Promise<string> {
  if (!config.jwtSecret) return secret;
  const iv = randomBytes(12);
  const data = await crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData: ABOUT}, await sealKey(), text.encode(secret));
  return `v1.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(data))}`;
}

/** The secret itself, or null: locked by another `JWT_SECRET`, or changed by somebody. */
export async function unlockSecret(stored: string): Promise<string | null> {
  if (isPlain(stored)) return stored;
  const [version, ivText, dataText] = stored.split('.');
  const iv = version === 'v1' && ivText ? fromBase64Url(ivText) : null;
  const data = dataText ? fromBase64Url(dataText) : null;
  if (!iv || !data || !config.jwtSecret) return null;
  try {
    return new TextDecoder().decode(await crypto.subtle.decrypt({name: 'AES-GCM', iv, additionalData: ABOUT}, await sealKey(), data));
  } catch {
    return null;
  }
}
