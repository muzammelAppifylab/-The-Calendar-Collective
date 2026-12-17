import {sha256Hex} from './encoding';

/**
 * How a phone app (or any client that is not a browser page) is told apart from a browser
 * (docs/agent/mobile-api.md). It sends `Authorization: Bearer <access token>` on signed-in calls
 * and `X-Device-Id: <its install's random id>` on every call.
 *
 * A request carrying either header is a TOKEN CLIENT:
 *   - its viewer comes from the bearer token ONLY: auth cookies on it are never read (`session.ts`);
 *   - it needs no CSRF token (`guards.ts`): CSRF abuses cookies a browser adds by itself, and another
 *     site's page cannot add these headers without a CORS preflight this site never allows.
 */
export const DEVICE_ID_HEADER = 'x-device-id';

/** 16 to 128 URL-safe characters: a random id the app makes once per install. */
const DEVICE_ID = /^[A-Za-z0-9_-]{16,128}$/;

/** The bearer token, `null` when the header is there but malformed, `undefined` when there is none. */
export function bearerOf(request: Request): string | null | undefined {
  const header = request.headers.get('authorization');
  if (header === null) return undefined;
  const match = /^Bearer[ ]+([A-Za-z0-9_.-]{1,2048})[ ]*$/i.exec(header);
  return match ? match[1]! : null;
}

/** The app install's id from `X-Device-Id`, or null when absent or malformed. */
export function deviceIdOf(request: Request): string | null {
  const value = request.headers.get(DEVICE_ID_HEADER);
  return value && DEVICE_ID.test(value) ? value : null;
}

/** Whether this request comes from a token client (see above). */
export function isTokenClient(request: Request): boolean {
  return request.headers.has(DEVICE_ID_HEADER) || /^Bearer\b/i.test(request.headers.get('authorization') ?? '');
}

/** What is stored for a device id: its SHA-256 (the id is random, so a plain hash is enough). */
export const deviceIdHash = (deviceId: string) => sha256Hex(`device:${deviceId}`);
