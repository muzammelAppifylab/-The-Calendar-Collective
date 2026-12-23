# A phone app on this backend

Read this before any work a phone app depends on: its routes (`src/server/mobile/`), sign-in from the app, the
contract (`docs/api-contract-mobile-v<N>.md`), or code those routes reuse. The app is a separate project with its own
editor and AI. On a website it uses THIS site's backend, database and users: one account works on both. A project with
`site-mode.json` (backend only, `backend-only.md`) has no website: the app is its only client, with the same layout.

## In short
- **The app has its OWN routes**, separate from the website's: `/site-api/mobile/v1/*`, the code in
  `src/server/mobile/v1/`. The app calls nothing else of this backend but the platform's sign-in (`/site-api/auth/…`).
- **Versioned by the app's API version.** A published version never changes in a way that breaks it: an app build in
  people's phones keeps calling it for months. A breaking change is a new version (`v2`) beside it. Keep `v1` until the
  owner retires it.
- **One way: mobile → website, read only.** Mobile code imports only what can't change the website: the platform's
  helpers (`src/platform/`: guards, `getDb`, files, email…), `src/lib/`, the website's services in
  `src/server/services/`, and the Prisma client. Never `src/server/app.ts`, `src/server/routes/`, `src/middleware.ts`,
  the platform's own route apps (`authRoutes`, `adminRoutes`, `src/platform/auth/routes.ts`…) or anything else that
  mounts or patches the website's routes: `tests/mobile-boundary.test.ts` refuses it. The website's code never imports
  from `src/server/mobile/`, and is never changed to suit the app.
- **One contract per version**: `docs/api-contract-mobile-v1.md`, updated in the same change as its routes.
- Sign-in is the platform's (below). Never write sign-in, token or password code, and never a second user table.

## Who changes what (a website with a linked phone app)
- **The app's editor** changes only `src/server/mobile/`, `tests/mobile/` and `docs/api-contract-mobile-v*.md`. Every
  other file is the website's: the platform refuses a commit or a publish from the app's editor that changes one. If
  the app truly needs a change to the website's code (a service, a model, a migration, a package), don't work around
  it: tell the owner in plain words what to change and why, and have it done in the website's editor.
- **The website's editor** changes the website's code as it always has, and leaves `src/server/mobile/` to the app's
  editor. Never import from it, and keep what the mobile code imports working: run `npm test` (its
  `tests/mobile-boundary.test.ts` and `tests/mobile/` are the mobile check) and `npm run build` before saying it's done.
  A type error in `src/server/mobile/` after your change means you broke the app: keep the old function or field next
  to the new one.
- **One writer at a time.** When the server side of the repo is read-only and a commit is refused, the other editor is
  changing the backend: read it, change it once that editor is idle, and never work around it (no `chmod`, no
  `--no-verify`, no copy elsewhere). Do the rest of the task meanwhile, or tell the owner in one line.
- A backend only project has no website: its app's editor owns the whole project, with the same folder and versions.

## The folder (`src/platform/mobile-api.ts`)
```
src/server/mobile/index.ts       mobileVersions({v1})         ← mounted once in src/server/app.ts: .route('/mobile', mobileRoutes)
src/server/mobile/v1/index.ts    mobileVersion('v1').get(…)   ← this version's routes
src/server/mobile/v1/<name>.ts   new Hono<MobileEnv>()…       ← one file per feature, .route('/<name>', …) in v1/index.ts
tests/mobile/v1.test.ts          the version's tests
docs/api-contract-mobile-v1.md   its contract
```
- Every request of a version has `c.var.appClient`: `apiVersion` (`'v1'`), `appVersion` (`'1.4.0+12'` from
  `X-App-Version`, or null), `platform` (`'android'`, `'ios'`, `'web'`, or null) and `atLeast('1.4.0')`. Use it to keep an
  old build working ("builds below 1.4.0 get the old shape") or in a log line; never for access: it is what the app
  says, so the same guards and permissions decide.
- A route is a normal Site API route (`site-api.md`): validator, `withViewer → requireAuth → requirePermission → withDb`,
  explicit `select`, keyset pages. Answer only what the app shows (`security.md`). Dates as ISO strings, money as
  integer minor units with the currency, a list as `{items, next}` with `?after=&limit=`, files as the platform's links
  (`files.md`).
- Reuse, don't copy: call the website's service or query helper from the mobile route, from `src/server/services/`
  or `src/lib/`. Logic only the website's routes have today (inside `src/server/routes/*.ts`) is not importable: ask the
  owner to have the website's editor move it into `src/server/services/<name>.ts` (the routes then call it too), then
  import it. Logic that only the app needs goes in the mobile folder.

## Versions
1. Adding is not breaking: a new route, a new optional request field, a new answer field. Do it in the current version.
2. Breaking is: removing or renaming a route or a field, changing its type or meaning, a new required request field, a
   stricter rule. Never in a published version. Copy `v1/` to `v2/` (importing what is unchanged from `v1/`), change
   `v2/`, add `v2` to `mobileVersions({v1, v2})`, write `docs/api-contract-mobile-v2.md`, and tell the owner the app's
   next build must use v2. `v1` keeps answering as it did.
3. Retire a version only when the owner says no installed build uses it: delete its folder, its line and its contract.
4. A database change under a published version keeps that version's answers the same (a new column, not a renamed one).

## Sign-in for the app (built in, `src/platform/auth/token.ts`, not versioned)
Every call from the app sends `X-Device-Id: <its install's random id>` (16 to 128 letters, digits, `-`, `_`), made once
per install and kept in the phone's keychain, plus `X-App-Version` and `X-App-Platform`. Signed-in calls also send
`Authorization: Bearer <accessToken>`. A bearer token is bound to the install it was issued to: sent without
`X-Device-Id`, or with another install's id, it signs no one in (`401`).

| Call | Body | Answer |
| --- | --- | --- |
| `POST /site-api/auth/token` | `{email, password}` | `200 {ok, user, accessToken, refreshToken, tokenType: 'Bearer', expiresIn: 600}`, or `202 {twoFactor: true, challenge}` |
| `POST /site-api/auth/token/two-factor` | `{challenge, code}` | the tokens (the authenticator code or a recovery code) |
| `POST /site-api/auth/token/code` | `{email}` | emails a 6-digit sign-in code (always the same answer) |
| `POST /site-api/auth/token/code/verify` | `{email, code}` | the tokens, or the two-step challenge |
| `POST /site-api/auth/register` | `{email, name, password}` | `202`: a sign-up code is emailed (as on the website) |
| `POST /site-api/auth/token/register/verify` | `{email, code}` | `201`: the new account, and the tokens |
| `POST /site-api/auth/token/refresh` | `{refreshToken}` | `200` new tokens; `409 refresh_race`: use the newest tokens and retry; `401 signed_out`: sign in again |
| `POST /site-api/auth/token/revoke` | `{refreshToken}` | `200`: this install is signed out |
| `POST /site-api/auth/logout-all` | (bearer) | every device and app install is signed out |
| `POST /site-api/auth/change-password` | `{currentPassword, newPassword}` (bearer) | `200 {ok, message}` and new tokens for this install: keep them; every other device is signed out |

- The same checks as the website, in the same words: wrong password, unconfirmed email, suspended account, two-step
  sign-in, the rate limits (`429` with `Retry-After`).
- `withViewer`, `requireAuth`, `requirePermission`, `can`, `permissionScope` and `getViewer` read the bearer token
  (`src/platform/auth/bearer.ts`); `c.var.viewer.token` is `true` for the app. Don't branch on it for access.
- The access token lasts 10 minutes. A `401 token_expired` (or `signed_out`): refresh once, retry once. A refresh token
  works once, only with the install id it was issued to. If the answer to a refresh never arrived, sending the same
  refresh token again within 2 minutes gets new tokens. Only hashes are stored.
- A password change, a reset, a suspension or "sign out everywhere" ends app sign-ins too, at once.
- A token never makes the owner: the owner comes only from "View as admin" in the dashboard (`auth.md`).
- No CSRF token: an app's calls are never signed in by cookies. **Never add CORS** (`Access-Control-Allow-*`): that is
  what keeps these headers safe from other sites.

## `docs/api-contract-mobile-v<N>.md`: its shape
```md
## GET /jobs?after=&limit=
Auth: none. Answer 200: {items: [{id: number, slug: string, title: string, postedAt: string (ISO)}], next: string | null}
Errors: 422 invalid_input.
Since: 2026-11-30. Used by: the app's Jobs tab.
```
One section per route: method and path, auth (none, signed in, a permission), request fields, answer fields with types,
errors, since, who uses it. Fields marked `deprecated` stay until the owner says no installed build uses them. Before a
backend change goes live, the platform warns when a version's routes changed and its contract didn't.

## Without the helper (a site below the version that brought it)
No `src/platform/mobile-api.ts` or no `src/server/mobile/` means this site is older than the app's own routes:
- Upgrade first (`upgrade.md`, "Coming from below 0.10.34"); it brings the helper, the folder and the mount line.
- Can't upgrade yet: in the WEBSITE's editor, make the same layout by hand: `src/server/mobile/v1/index.ts` exporting
  `v1 = new Hono()` with its routes chained on it, `src/server/mobile/index.ts` exporting
  `mobileRoutes = new Hono().route('/v1', v1)`, and `.route('/mobile', mobileRoutes)` in `src/server/app.ts` before
  `.notFound`. Read `X-App-Version` with `c.req.header('x-app-version')` where a route needs it. The app's editor can't
  add the mount line (it is the website's file): it asks the owner.
- No `src/platform/auth/token.ts`: the app can't sign in yet. Sign-in is security code you never write yourself: the
  upgrade is the only way; until then the app reads only what needs no sign-in. Say so to the owner in one line.
