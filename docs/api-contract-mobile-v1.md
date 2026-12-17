# Phone app API contract: v1

What version 1 of the phone app's API takes and answers: `/site-api/mobile/v1/*`, the routes in
`src/server/mobile/v1/` (`docs/agent/mobile-api.md`). App builds in people's phones call this version for months:
never remove or rename a field or route here, and never change what one means or its type. A breaking change is
version 2 (`src/server/mobile/v2/`, `docs/api-contract-mobile-v2.md`). Keep this file up to date in the same change.

Base: `https://<this site>/site-api/mobile/v1`. Errors: `{error, message}` (and `fields` on `422 invalid_input`).
Every call sends `X-Device-Id`, `X-App-Version` (`1.4.0+12`) and `X-App-Platform` (`android`, `ios`, `web`).
Signed-in calls send `Authorization: Bearer <accessToken>`.

## Sign-in (the platform's, not versioned: `/site-api/auth/token…`)
- `POST /site-api/auth/token` `{email, password}` → `200 {ok, user: {id, name, email, emailVerified}, accessToken, refreshToken, tokenType, expiresIn}`
  or `202 {twoFactor: true, challenge}`. Errors: `401 invalid_credentials`, `403 email_unverified | account_suspended | owner_account`, `429 rate_limited`.
- `POST /site-api/auth/token/two-factor` `{challenge, code}`, `POST /site-api/auth/token/code` `{email}`,
  `POST /site-api/auth/token/code/verify` `{email, code}`, `POST /site-api/auth/register` `{email, name, password}`,
  `POST /site-api/auth/token/register/verify` `{email, code}`: as above.
- `POST /site-api/auth/token/refresh` `{refreshToken}` → new tokens; `409 refresh_race`, `401 signed_out`.
- `POST /site-api/auth/token/revoke` `{refreshToken}` → `{ok: true}`. `POST /site-api/auth/logout-all` (signed in) → `{ok: true}`.

## GET /status
Auth: none. Answer 200: `{ok: true, apiVersion: 'v1', appVersion: string | null, platform: string | null}`.
Since: 0.10.34. Used by: the app's "can I reach the server" check.

## GET /me
Auth: signed in. Answer 200: `{user: {id: number, name: string | null, email: string | null, emailVerified: boolean}}`.
Errors: `401 token_expired` (refresh once, retry once), `401 signed_out`.
Since: 0.10.34. Used by: the app's account screen.

<!-- One section per route: method and path, auth (none, signed in, a permission), request fields, answer fields
with types, errors, since, who uses it. Fields marked `deprecated` stay until the owner says no installed build uses them. -->
