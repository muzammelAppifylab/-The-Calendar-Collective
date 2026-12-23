import {Hono} from 'hono';
import {createMiddleware} from 'hono/factory';

/**
 * The phone app's own API (docs/agent/mobile-api.md): `/site-api/mobile/<version>/*`, separate from
 * the website's routes and versioned by the APP's API version. An app build in people's phones keeps
 * calling the version it was built against, so a published version never changes in a way that breaks
 * it: a breaking change is a new version (`v2`) beside the old one.
 *
 *   src/server/mobile/index.ts      mobileVersions({v1, v2…})   mounted at /site-api/mobile in app.ts
 *   src/server/mobile/v1/index.ts   mobileVersion('v1') + its routes
 *
 * Every request of a version carries `c.var.appClient`: the version in the path, and what the app says
 * about itself (`X-App-Version: 1.4.0+12`, `X-App-Platform: android | ios | web`), checked and never
 * trusted for access: the same guards and permissions decide as on any route.
 */

/** What the phone app says about itself, read from its headers. Never used for access. */
export interface AppClient {
  /** The API version in the path: 'v1', 'v2'… */
  apiVersion: string;
  /** The app's own version (`1.4.0+12`: name + build number), or null when not sent or malformed. */
  appVersion: string | null;
  /** 'android' | 'ios' | 'web' | another short word the app sent, or null. */
  platform: string | null;
  /** True when the app's version is at least `min` (`'1.4.0'`); an unknown version is never at least. */
  atLeast(min: string): boolean;
}

export type MobileEnv = {Variables: {appClient: AppClient}};

export const APP_VERSION_HEADER = 'x-app-version';
export const APP_PLATFORM_HEADER = 'x-app-platform';

const VERSION_NAME = /^v[1-9][0-9]{0,2}$/;
const APP_VERSION = /^[0-9]{1,6}(?:\.[0-9]{1,6}){0,3}(?:\+[0-9]{1,9})?$/;
const PLATFORM = /^[a-z]{2,16}$/;

/** `1.4.0+12` → [1, 4, 0, 12]; the build number counts after the name. */
function versionParts(version: string): number[] {
  const [name = '', build] = version.split('+');
  const parts = name.split('.').map(Number);
  while (parts.length < 4) parts.push(0);
  return [...parts.slice(0, 4), Number(build ?? 0)];
}

/** -1, 0 or 1. Both must be versions as `X-App-Version` carries them. */
export function compareAppVersions(a: string, b: string): number {
  const x = versionParts(a);
  const y = versionParts(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1;
  return 0;
}

/** Reads the app's headers (pure: tests and routes outside a version may use it). */
export function appClientOf(request: Request, apiVersion: string): AppClient {
  const rawVersion = request.headers.get(APP_VERSION_HEADER)?.trim() ?? '';
  const rawPlatform = request.headers.get(APP_PLATFORM_HEADER)?.trim().toLowerCase() ?? '';
  const appVersion = APP_VERSION.test(rawVersion) ? rawVersion : null;
  return {
    apiVersion,
    appVersion,
    platform: PLATFORM.test(rawPlatform) ? rawPlatform : null,
    atLeast: (min: string) => appVersion !== null && APP_VERSION.test(min) && compareAppVersions(appVersion, min) >= 0,
  };
}

/**
 * One API version's Hono app: chain its routes on it (`mobileVersion('v1').get('/me', …)`). Every
 * answer is private (`Cache-Control: private, no-store`) and names its version (`X-Api-Version`).
 */
export function mobileVersion(version: string) {
  if (!VERSION_NAME.test(version)) throw new Error(`mobile API version must be v1, v2…, got ${version}`);
  return new Hono<MobileEnv>().use(
    createMiddleware<MobileEnv>(async (c, next) => {
      c.set('appClient', appClientOf(c.req.raw, version));
      await next();
      c.header('X-Api-Version', version);
      if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'private, no-store');
    })
  );
}

/**
 * Every version, side by side, for ONE `.route('/mobile', …)` line in `src/server/app.ts`. A version
 * stays here until the owner retires it (no installed build uses it). An unknown version or path
 * answers the Site API's `404 not_found`.
 */
export function mobileVersions(versions: Record<string, Hono<any, any, any>>) {
  const root = new Hono();
  for (const [name, routes] of Object.entries(versions)) {
    if (!VERSION_NAME.test(name)) throw new Error(`mobile API version must be v1, v2…, got ${name}`);
    root.route(`/${name}`, routes);
  }
  return root;
}
