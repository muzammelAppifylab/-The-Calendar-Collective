/**
 * Backend-only mode: the same project, the same platform helpers (sign-in, database, jobs, email, files),
 * with NO public pages. A phone app is the client. Switched on by the project's `site-mode.json`
 * (`{"mode": "backend"}`), which `backend-only-build.ts` reads at build and in the dev server; nothing
 * else turns it on or off. What is served: `backend-only-paths.ts`. Everything else answers a plain 404
 * (`src/middleware.ts`), and the build leaves no public page behind.
 */
export {BACKEND_ONLY_PREFIXES, servedInBackendMode} from './backend-only-paths';

/** Set at build (and in the dev server) from `site-mode.json`; '1' = backend only. */
export const backendOnly: boolean = import.meta.env.SITE_BACKEND_ONLY === '1';

/** What a public path answers in backend-only mode: no page, no hint of one. */
export function backendOnlyNotFound(): Response {
  return new Response(JSON.stringify({error: 'not_found'}), {
    status: 404,
    headers: {'content-type': 'application/json', 'cache-control': 'no-store'},
  });
}
