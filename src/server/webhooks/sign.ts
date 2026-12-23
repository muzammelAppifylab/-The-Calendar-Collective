import {randomBytes} from '../../platform/auth/encoding';

/**
 * Outgoing webhook signatures, the Standard Webhooks scheme (https://www.standardwebhooks.com), as
 * IntelForm's `webhooks/sign.ts`, so a receiver checks them with the `standardwebhooks` libraries:
 *
 *   webhook-id:        the event's ULID (`webhook_deliveries.event_id`): the same on every retry
 *   webhook-timestamp: unix seconds of THIS try (signed fresh, so a receiver's freshness window holds)
 *   webhook-signature: v1,<base64 HMAC-SHA256(key, "<id>.<timestamp>.<body>")>
 *
 * The secret is `whsec_` + base64 of 32 random bytes, one per subscription, kept server side and shown
 * once. Web Crypto only: runs on the Worker and in Node tests.
 */

export function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** A new signing secret: `whsec_` + base64 of 32 random bytes (50 characters). */
export function newWebhookSecret(): string {
  return `whsec_${toBase64(randomBytes(32))}`;
}

/** The key bytes of a `whsec_…` secret (a bare base64 secret works too). */
export function secretKey(secret: string): Uint8Array<ArrayBuffer> {
  return fromBase64(secret.startsWith('whsec_') ? secret.slice(6) : secret);
}

/** The `webhook-signature` header for one message. */
export async function signWebhook(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', secretKey(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return `v1,${toBase64(new Uint8Array(mac))}`;
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A ULID (26 Crockford base32 characters: 48 bits of milliseconds, 80 random bits): an event's `webhook-id`. */
export function ulid(now = Date.now()): string {
  let time = '';
  let t = Math.max(0, Math.floor(now));
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32]! + time;
    t = Math.floor(t / 32);
  }
  const bytes = randomBytes(16);
  let rand = '';
  for (let i = 0; i < 16; i++) rand += CROCKFORD[bytes[i]! & 31]!;
  return time + rand;
}
