/**
 * The paths a backend-only project serves (`backend-only.ts`). Pure, no imports and no `import.meta`: the
 * middleware (on the Worker) and the build (`backend-only-build.ts`, in Node) both read it.
 *
 *   /site-api/*      this app's own API (the Hono app in `src/server/`), what the phone app calls
 *   /api/*           the platform's API on this address
 *   /__platform/*    the platform's own paths (file uploads and links)
 *   /dashboard/*     the admin, and its old address /portal/*
 *   /account/*       the sign-in pages the admin needs
 *   /_astro/*        the built scripts and styles those pages load
 */
export const BACKEND_ONLY_PREFIXES = [
  '/site-api/',
  '/api/',
  '/__platform/',
  '/dashboard',
  '/portal',
  '/account/',
  '/_astro/',
] as const;

/** Is this path served in backend-only mode? `/dashboard` and `/portal` also match with no trailing slash. */
export function servedInBackendMode(pathname: string): boolean {
  return BACKEND_ONLY_PREFIXES.some(prefix =>
    prefix.endsWith('/')
      ? pathname.startsWith(prefix)
      : pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}
