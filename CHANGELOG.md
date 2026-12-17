# Changelog

Template releases. `npm run platform -- check` says when a newer one is out;
`npm run platform -- upgrade` applies it (see `scripts/platform.mjs`).
Managed by the template: replaced on upgrade.

## 0.10.36
Optional upgrade. The AI no longer hides Buy buttons in test mode. `ready` from the catalogue is the only thing
that shows or hides a Buy or Subscribe button; a live site the owner keeps in test mode still sells, with test
cards and `<TestModeBadge />`. A site whose code showed buttons only when `mode === 'live'` showed "Coming soon"
instead, so nobody could try a test purchase. `docs/agent/payments.md` (sandbox, step 1, "Never") and
`docs/agent/review.md` (a check for `mode` gates). No code changes.

## 0.10.35
Optional upgrade. The admin of a backend-only app (`site-mode.json`) is about the app, not a website:
- With `backendOnly` the dashboard leaves out the Jobs screen and its overview tile, setup step and "Post a job"
  button, and every "View the website" / "Back to the website" link (sidebar, account menu, sign-in prompt). The
  sign-in pages show no site menu, footer links, feed or sitemap, and their brand goes to `/dashboard`; the error
  and not-found pages go back to the dashboard, and a deleted account lands on the sign-in page
  (`src/portal/routes.tsx`, `src/portal/screens/overview.tsx`, `src/portal/screens/account.tsx`,
  `src/pages/dashboard/[...path].astro`, `src/layouts/Base.astro`, `src/pages/500.astro`,
  `src/components/NotFound.astro`). Websites are unchanged.
- The overview no longer greets the owner by the placeholder name "Site owner" ("Welcome back, Site"); it says
  "Welcome back" until they set their own name.
- `docs/agent/backend-only.md`: "The admin is about this app", with the steps for a project whose admin still shows them.
- Steps for an existing site: `docs/agent/upgrade.md`, "Coming from below 0.10.35".

## 0.10.34
Optional upgrade. A phone app on this backend. Upgrading to it or later needs the `refresh_tokens.device_id_hash` schema line and migration on every site (`upgrade.md`), phone app or not:
- Sign-in for a phone app (`src/platform/auth/token.ts`, `token-client.ts`, `bearer.ts`): `POST /site-api/auth/token` and
  its two-step, code, sign-up, refresh and revoke calls answer a short-lived access token and a refresh token bound to the
  app install (`X-Device-Id`, required with every bearer token). Every guard reads `Authorization: Bearer`; a token
  never makes the owner. An app whose refresh answer was lost (a timeout, the app closed mid-refresh) gets new tokens
  by sending the same refresh token again within 2 minutes, instead of being signed out. `POST
  /site-api/auth/change-password` from an app answers the install's new tokens (cookies only for a browser). New column
  `refresh_tokens.device_id_hash` (migration `20261130120000_app_device_tokens`).
- The phone app's own routes, separate from the website's and versioned by the app's API version:
  `/site-api/mobile/v1/*` in `src/server/mobile/v1/` (an example `status` and `me`), mounted once in
  `src/server/app.ts`; `src/platform/mobile-api.ts` (new): `mobileVersion`, `mobileVersions` and `c.var.appClient`
  (`X-App-Version`, `X-App-Platform`). Contract per version: `docs/api-contract-mobile-v1.md`.
- Backend-only mode (`site-mode.json`, `src/platform/backend-only*.ts`): no public pages, only the API and the admin.
- `docs/agent/mobile-api.md` (new): the folder, versions, one-way reuse (mobile code imports only the
  platform's helpers, `src/lib/`, `src/server/services/` and the Prisma client, never the website's routes; the website
  never imports the app's), who changes what, app sign-in. `docs/agent/backend-only.md` (new). `AGENTS.md`: one line points to them.
- Tests: `tests/integration/app-token.test.ts`, `tests/workerd-token.test.ts`, `tests/mobile/v1.test.ts`,
  `tests/mobile-boundary.test.ts` (the website never imports the app's routes, and the app's code
  never imports what mounts or patches the website's), `tests/backend-only.test.ts`.
- Steps for an existing site: `docs/agent/upgrade.md`, "Coming from below 0.10.34".

## 0.10.33
**Required upgrade.** Packages with known security problems:
- `package.json`: `"overrides": { "ws": "^8.23.0" }` (was 8.21.0 and 8.22.0: a high-severity memory exhaustion,
  GHSA-37g9-w4hg-h9qr, pinned by the Cloudflare build tools), and `package-lock.json`: `cross-spawn` 7.1.2 (was 7.0.6: a
  critical command injection on Windows, GHSA-ghv9-86vm-4v8m, through a build tool). `npm audit` reports no problem again.
- `AGENTS.md`: the required version is 0.10.33.

One email, each person's own values ("Hi Maya"), filled in and escaped by the platform:
- `src/platform/email.ts`: `template` (`{{name}}` tags in subject, html and text, the declared variables and your own
  `ref`) on `sendEmail` and `sendEmailBatch`, `variables` on `sendEmail` and on each batch recipient, and
  `previewEmail()` (new): one recipient's copy without sending, or the problem a send would have. A template send in the
  Preview is checked as a live one would be.
- `docs/agent/email.md`: "Each person's own values (templates)".
- `tests/email.test.ts`: templates and previews.
- Steps for an existing site: `docs/agent/upgrade.md`, "Coming from below 0.10.33".

## 0.10.32
Optional upgrade. Checking live updates in the editor:
- `npm run platform -- realtime` (new): the Preview's own realtime right now: people connected and the limit, the channels
  pages are listening on, the last 15 minutes (published, delivered to browsers) and the latest connections, with why any
  was turned away and what to fix.
- `npm run platform -- realtime send <channel> <event> [--data JSON]` (new): one test event, as your server would send it.
- `docs/agent/realtime.md`: "Checking it works".

## 0.10.31
Optional upgrade. Live updates: things that change on screen without a reload (a live order status, chat, new-message
badges, a live dashboard, who's online), carried by the platform on the site's own address:
- `src/platform/realtime.ts` (new, server): `publish` (one event to up to 100 channels), `publishBatch` (100 deliveries a
  call), `connectionToken` / `channelToken` (after your own check, a token granting exactly the channels a person may
  join), `channelState` and `presenceMembers`. Each answers `{ok: true, test, …}` or `{ok: false, problem, …}`; `problem`
  is one of `not_enabled`, `limit_reached`, `invalid`, `rate_limited`, `try_later`. Event data is 10 KB at most. In local development
  nothing is sent and the answer has `test: true`.
- `src/platform/realtime-client.ts` (new, browser): `useChannel`, `usePresence`, `useRealtimeStatus` and
  `connectRealtime`. One connection per page to `/__platform/realtime/socket`, a token from your own
  `POST /site-api/realtime/token`, reconnects and token refresh by themselves.
- `package.json`: `phoenix` 1.8.17 (the browser's socket client) and `@types/phoenix` 1.6.8.
- `docs/agent/realtime.md` (new) and its row and rule in `AGENTS.md`: channels and who may listen, the token route,
  publishing after your write, listening and catching up, the problems to handle, Preview and local development.
- `tests/realtime.test.ts` (new).
- Steps for an existing site: `docs/agent/upgrade.md`, "Coming from below 0.10.31".

## 0.10.30
Optional upgrade. The app's own email (receipts, reminders, notices, newsletters), sent by the platform from the owner's domain:
- `src/platform/email.ts` (new): `sendEmail` (transactional or marketing; `to`, `cc`, `bcc`, subject, HTML and text, reply-to,
  tags, metadata, `scheduledAt`, and a required `idempotencyKey` built from your own record's id), `sendEmailBatch` (the same
  email to up to 1,000 recipients a call, each addressed alone) and `emailStatus`. Each answers `{ok: true, test, …}` or
  `{ok: false, problem, …}`; `problem` is one of `not_set_up`, `marketing_not_set_up`, `no_emails`, `marketing_not_included`,
  `domain_not_verified`, `paused`, `daily_limit`, `trial_recipient`, `try_later`, `invalid`, `conflict`, `not_found`. `html` and
  `text` are 500,000 characters together at most, and a call is 1 MB at most. In the editor's Preview, on a staging copy and in
  local development nothing is emailed and the answer has `test: true`.
- `docs/agent/email.md` (new) and its row in `AGENTS.md`: who may be emailed, transactional or marketing, consent for
  newsletters, keys from your own ids, lists from a background job, what to do for each problem, test mode.
- `tests/email.test.ts` (new).
- `AGENTS.md`: the blog post and content collection recipes moved, word for word, to `docs/agent/seo.md` ("Content in the
  repo"); the portal screen and separate app recipes to `docs/agent/ui.md`, the file upload recipe to `docs/agent/files.md`
  and the video recipe to `docs/agent/video.md` ("In short"), so the file stays well under 32 KiB. A short line stays for each.
- `AGENTS.md`, `docs/agent/auth.md`, `orders-and-stock.md`, `upgrade.md`: to email the owner, the app sends to an address the
  owner saved in its settings. The `notification` email kind these named was removed from the platform earlier.
- Steps for an existing site: `docs/agent/upgrade.md`, "Coming from below 0.10.30".

## 0.10.29
**Required upgrade.** Live meetings and webinars:
- `src/platform/meetings.ts` (new): schedule (`createMeeting`, your own id as `externalRef`), go live (`startMeeting`, holds the
  package's minutes), a link per person after your own check (`meetingLink`), end, cancel, `meetingUsage`, and recordings:
  `meetingRecording` (where it stands, never a raw link) and `saveMeetingRecording` (keep it as one of this app's videos).
- `docs/agent/meetings.md` (new) and its row in `AGENTS.md`: meeting or webinar, minutes, the flow, keeping a recording, the
  errors to handle.
- Steps for an existing site: `docs/agent/upgrade.md`, "Coming from below 0.10.29".

## 0.10.28

A website the owner turned into an app (the database toggle) moves onto this template. Not a required upgrade.
- `AGENTS.md` "A website the owner turned into an app" (new): when `template.json` says `astro-static`, move the site first;
  never refuse an app feature because the code is static.
- `docs/agent/upgrade.md` "From a website" (new): the steps, keeping every page, post, image and the website's look.

## 0.10.27

**Required upgrade.** The owner's own files: they upload photos, documents and videos in the dashboard (Storage, or the
editor's Files button) without any code, and the AI finds them by name.
- `npm run platform -- files search <words> [--kind …] [--library]` and `files videos <words>` (new): the owner's files and
  videos by name, with the editor's Site Key (never printed). In the editor the key also finds the owner's live library
  files, read only.
- `docs/agent/files.md` "Files the owner uploaded" (new), `docs/agent/video.md` "Videos the owner uploaded" (new): find,
  never guess; one match → use it, several → ask which, none → ask the owner to upload it; how each kind is used.
- `src/platform/files.ts`: `listFiles` takes `q`, `kind` and `source`; files carry `source`, `publicPath` and
  `publicUrl` (a public file's permanent link straight from the file CDN: keep it in your table and put it in pages;
  `publicFileUrl(file)` returns it when the file has it).
  `src/platform/video.ts`: `listVideos` takes `q`.
- Steps for an existing site: `docs/agent/upgrade.md` "Coming from below 0.10.27".

## 0.10.26

**Required upgrade.** A package with a known security problem: `effect` 3.20.0 (a high-severity ReDoS,
GHSA-7589-6fvf-x4pw), which `prisma` pulls in through `@prisma/config` at an exact version. `package.json` now has
`"overrides": { "effect": "3.22.5" }`, so `npm audit` reports no problem again.
- The dashboard: clicking the user menu or the theme menu did nothing on a wide screen (the menu opened off screen, measured
  from the top bar). `Menu` is now drawn in `<body>`; the user menu shows who is signed in and the theme, with the current
  choice checked, then Your account, Back to the website and Sign out. `Menu` takes a `header` and items with `checked`.
- Steps for an existing site: `docs/agent/upgrade.md` step 3 (the `effect` override; "Coming from below 0.10.26" for the menus).

## 0.10.25
Optional upgrade, rules only. What the AI is told about the Preview and git in the editor:
- `docs/agent/preview.md` (new): the Preview runs on one fixed port per site kind; a command to see, read and restart it, and
  where its log is; a fix-it checklist (port taken, missing packages, crashed server, stale generated file, merge markers);
  generated files are never edited by hand; `origin` is the platform's git proxy (a push answers 403 once the editor session
  ended); a new variable reaches the Preview only at the next Open, which stops every process in the sandbox.
- `AGENTS.md`: "How changes go live" and the Preview rules come right after "Every task", and the file is under 32 KiB, so an
  agent that reads only the first 32 KiB (Codex) reads all of it. Moved out, word for word: the version list and the developer
  merge steps to `docs/agent/upgrade.md`; the full "Buttons and forms" and dashboard rules to `docs/agent/ui.md` (a short
  version stays). Selling, files and video are said more briefly (the detail is in their topic docs).
- `docs/agent/publishing.md`: points to `preview.md`; what `origin` is.
- Steps for an existing site: `docs/agent/upgrade.md` step 8.

## 0.10.24
- The player: resume tries again, briefly, when the first seek lands at the start (a source that can't seek yet).
- The player: YouTube plays on pages that send no referrer (the frame sends the site's origin), Wistia plays on the first press, and a YouTube or Vimeo error shows the site's own "can't play" screen.

**Required upgrade.** Selling with the owner's own payment account, the owner picks:
- `src/platform/payment-providers/` (new): small server-only `fetch` clients, no SDK to install, for an app that lets the owner
  pick Ezypay, Stripe or PayPal in its admin. `ezypay.ts` (prices, connected gateways, checkout as a form, popup or payment
  window, payment and subscription reads, cancel, the `ezy-signature` check plus the event re-read), `stripe.ts` (Product +
  Price, Checkout Session for subscriptions and one-time, subscription read and cancel, Billing Portal, `Stripe-Signature` over
  the raw body), `paypal.ts` (product + plan, subscription approval link, read and cancel, `verify-webhook-signature` with the
  raw event), `keys.ts` (the secret names, the mode from the keys, a live key never in the Preview, `keyStatus` booleans only),
  `access.ts` (active, trialing and past due to the period end, then a re-check), `money.ts`, `signature.ts` (5-minute
  tolerance, constant time). Checkout takes a stored price row, never an amount.
- `docs/agent/payments-providers.md` (new), `AGENTS.md`, `docs/agent/payments.md`, `docs/agent/store-apps.md`: when to use the
  built-in payments and when the owner's own account; an app that sells supports all three and the owner picks; keys on the
  Secrets page (sandbox under Staging, live under Production), the webhook URL, copy-paste routes, security and access rules.
- `.env.example`: the provider secret names (empty).
- Quick and bounded: the webhook checks and the subscription reads (`get…Subscription`) time out after 4 s (checkout
  creation keeps 10 s); concurrent PayPal calls share ONE token request; `settleWithin()` (`access.ts`) lets a gated page
  wait 1.5 s at most on a re-read, then decide from the stored row while the re-read finishes after the answer.
- Webhook hardening: `webhookIpAllowed()` (`webhook-limit.ts`, new), a per-IP limit for `/site-api/payment-webhooks/*`;
  `paypalTransmissionFresh()`, run first by `verifyPaypalWebhook`, drops a delivery more than 5 minutes old before PayPal's
  verify call; the doc says when to pass Ezypay's `requireSignature: true`.
- Steps for an existing site: `docs/agent/upgrade.md`, "Coming from below 0.10.24".
- `AGENTS.md`, `docs/agent/video.md`: the video rule no longer bans comedy or entertainment as such; never movies or
  films, TV dramas, music videos or indecent content.

## 0.10.23

**Required upgrade.** Video on demand:
- `src/platform/video.ts` (new): the platform's video, server side with the Site Key: `createUpload()`, `confirm()`, `getVideo()`,
  `getVideos(ids)` (up to 50 in one call), `listVideos()`, `videoUsage()`, `videoOrigins()`, `playback()` (a fresh link for one
  viewer, with their id and IP; a guest sends `guest: true` and must send the IP), `allowVideo(Astro.csp, Astro.url)` (the video service on that page's CSP only, from the static
  `/origins` call: 1.5 s at most, remembered 10 minutes, a failure 1 minute, one request at a time; a local
  `http://localhost`/`127.0.0.1` platform is accepted only on a page served locally, then also in `media-src`/`img-src`).
  Also as one object,
  `video.*`. No delete: the owner deletes videos in the dashboard.
- `src/platform/video-browser.ts` (new): `uploadVideo()` sends the bytes straight to the video service (resumable, in parts, with
  progress, retry, resume after a reload and cancel), `attachVideo()` plays a link (HLS natively on Safari, hls.js elsewhere,
  loaded only on play), `videoProblem()` the plain words for each state. Types for the states and error codes.
- `src/platform/player/` (new): the platform's video player (Video.js 10): HLS, YouTube and Vimeo (Wistia in its own iframe), captions, key
  moments (chapters), watermark with the viewer's name, resume, speed and quality, keyboard; and a signed link renewed about
  2 minutes before it ends and when the stream refuses a part, from the same moment. `player.css` its look.
- `src/components/video/VideoPlayer.tsx` and `src/portal/video/VideoUpload.tsx` (new, this site's own): the player for a
  platform video or a YouTube, Vimeo or Wistia embed (`embedUrl`), with a screen for each state, and the dashboard's upload box.
- `src/platform/video.ts`: `allowVideoEmbeds(Astro.csp, kinds)` lets a page load YouTube's or Vimeo's player API (Wistia: its
  iframe only, `frame-src`).
- `package.json`: `@videojs/react`, `@videojs/hlsjs-video`, `@videojs/youtube-video` and `@videojs/vimeo-video` 10.3.0
  (the player; hls.js comes with it); `astro` and `hono` raised to versions without known
  security problems.
- `AGENTS.md`, `docs/agent/files.md`, `docs/agent/video.md`: files and video ALWAYS use the platform's built-in storage
  and video; never offer the owner's own bucket, S3, R2 or a video host; video is the built-in upload or an embed
  (YouTube, Vimeo, Wistia: `fast.wistia.net` added to the CSP's `frame-src` and the sanitizer), never a direct file
  link; no storage or video yet → tell the owner to add it on the Storage page. Own storage only when the owner asks,
  with a plain warning.
- `docs/agent/video.md` (new), `AGENTS.md`, `docs/agent/files.md`: when to use platform video, who may watch (the app decides
  first), a link per viewer per view, each state's screen, hours kept and watched, and a site without the helper.
- `src/platform/auth/after-sign-in.ts` (new): after every sign-in (password, emailed code, two-step, sign-up code, "View as
  admin"), someone who can open the admin lands on `/dashboard/` unless `next` is already a `/dashboard/…` or `/portal/…` link;
  everyone else as before. `src/lib/account.ts` `nextParam()`: the sign-in pages send only their own `?next=`.
- Store listings: a read-only demo admin for the store's previews. `npm run platform -- demo-login --email … --password …`
  writes `prisma/demo-login.sql` (data only: a `Demo (read-only)` role with the catalogue's read and view permissions, and that
  user on it); the platform runs it only on its previews and a real install deletes it. `src/platform/DemoLogin.astro` (new,
  on `src/pages/account/login.astro`) shows the demo's email and password with copy buttons and "Fill in", only where the
  platform set `SITE_DEMO_LOGIN` (`config.demoLogin`, `GET /site-api/auth/demo-login`). `docs/agent/store-apps.md` (new).
- `AGENTS.md`, `docs/agent/video.md` "What video is for": the platform's video is for teaching, coaching, courses, talks,
  workshops, Q&A and group or business video; never build movie, film, TV-drama, music-video or entertainment
  features on it, and refuse such a request in one plain line; a "series" is a learning or coaching show.
- `src/platform/player/`: the solid-band skin is `dark` (was `cinema`; a saved `cinema` config still reads as `dark`).
- Steps for an existing site: `docs/agent/upgrade.md`, "Coming from below 0.10.23".

## 0.10.22

**Required upgrade.** File uploads go straight to storage:
- `src/platform/files.ts`: `createUpload()` asks for a direct upload. The upload URL is the storage itself, signed for exactly the
  file's size and type (the storage refuses anything else), so uploads work on every domain, including a custom one where the
  older path on the site's own address could be refused. New `allowFileUploads(Astro.csp, Astro.url)` adds the storage to the
  uploading page's CSP only. One file can now be up to 5 GB (was 100 MB).
- `src/platform/files-browser.ts`: `putFile()` sends to the storage and explains a refusal (`E_UPLOAD_REFUSED`).
- `docs/agent/files.md`, `AGENTS.md`: every upload feature sets and enforces its own types and size limit; the platform's 5 GB is
  only a ceiling. `completeUpload()` checks the stored size and type.

## 0.10.21

**Required upgrade.** A list in raw SQL works on the live database:
- `src/platform/db-socket.ts`: a JS array bound as one raw-SQL parameter (`unnest(${ids}::text[])`, `= ANY(${ids})`) is sent as a
  Postgres array literal. Before, Prisma's conversion sent it as `a,b` and the live database refused it (`22P02 malformed array literal`),
  while local Postgres accepted it, so it passed every local test and failed only once deployed. `tests/db-socket.test.ts` covers it.
- `docs/agent/database.md`: don't read a page of ids and then the rows for them; read them in one statement.

## 0.10.20

**Required upgrade.** Clearer steps on a developer's own computer:
- `scripts/platform.mjs`: `check` on a `template.json` left on another version than the rest says to finish the merge, or to put
  back only `template.json` from the release the other files are on (`git checkout v<that version> -- template.json`).
- `AGENTS.md`, `README.md`, `docs/agent/upgrade.md`: the merge command names no version
  (`git merge "$(git describe --tags --abbrev=0 upstream/main)"` takes the newest release); one command per line, so they also run in
  Windows PowerShell; a `package-lock.json` conflict: `git checkout --theirs package-lock.json`, then `npm install`; the template's own
  files keep no changes of yours (describe your project in `README.md`).
- `AGENTS.md`: a placeholder still in double braces is not filled in (a copy outside the editor): never open it as a URL or path;
  read `docs/agent/` in the project instead. `npm run platform -- docs` names its `--site`.
- `docs/agent/roles-and-permissions.md`, `AGENTS.md`, `src/server/permissions.ts`: a new permission also gets its line in
  `tests/permissions.test.ts`, which lists every codename and ability on purpose.
- `docs/agent/database.md`: `npm run db:seed` loads the sample data on your own computer (run it twice: both must pass).
- `README.md`: what `npm run setup` does and doesn't, and why a repeat sign-up prints no new code.
- `tests/integration/account-security.test.ts`: the two-step sign-in test no longer fails when it runs across a 30-second code window.

Steps for an existing site: `docs/agent/upgrade.md` step 8.

## 0.10.19

Required upgrade. The template's own files are checked:
- `scripts/managed-files.json`: this release's list of the template's own files (`src/platform/`, `docs/agent/`, `AGENTS.md`,
  `CLAUDE.md`, `GEMINI.md`, `template.json`, `CHANGELOG.md`, `scripts/platform.mjs`) with their sha256. Never edit it.
- `npm run platform -- check` compares them byte for byte and says how to put one back (`git checkout v<version> -- <file>`); on a
  clone of the template's repository it reads the `upstream` remote's release tags; a store listing (with `store-check.mjs`) is also
  checked for its sample data, `prisma/seed.sql`, which a web app listing must have. Exit 1 when something is to fix.
- `.gitattributes`: every text file is LF, also on a Windows checkout.
- `AGENTS.md`, `README.md` and `docs/agent/upgrade.md`: the template's own files listed, releases by `git merge` only (no download).

## 0.10.18

Required upgrade. Ready for building on your own computer:
- **Local development mode** (`src/platform/local-dev.ts`): with no `SITE_KEY`, in `npm run dev` only, sign-up and sign-in codes and
  account links are printed in the terminal instead of emailed, and `npm run platform -- dev-admin <email>` gives a local user the
  `admin` role in a local database. Off with any Site Key, in the Preview, with `NODE_ENV=production` and in every build. Never an owner.
- `npm run platform -- check` / `upgrade` on a downloaded copy say how to upgrade it (`--from` an unzipped newer template); files a
  download adds beside the template are never copied in.
- `prisma/seed.sql` follows the seed rules: `BEGIN;` … `COMMIT;`, stops on a job board in use, safe twice (`database.md`).
- `npm run setup` (Node and packages, `.env` with a new `JWT_SECRET`, a database check, the migrations), `docker-compose.yml` for a
  local Postgres, `.nvmrc`, `.editorconfig`, and the scripts `check`, `db:migrate`, `db:seed`, `dev-admin`.
- README rewritten as a full guide for your own computer (quick start, settings, admin account, updates by `git merge` of a release
  tag, troubleshooting, FAQ); every variable in `.env.example` explained.
- `AGENTS.md`: on a developer's own computer, read `DEVELOPERS.md` when there is one, and take releases from an `upstream` remote by merge.
- Old entries below no longer name the old prefixed variables and paths.
Steps for an existing site: `docs/agent/upgrade.md` step 6.

## 0.10.17

Security release, required. No code change: dependencies with published advisories are updated: `undici` (4 high: 7.30.1 and 8.12.4), `fast-uri`, `seroval`, the Cloudflare dev tooling (`wrangler`, `miniflare`, `@cloudflare/vite-plugin`) and `vitest` 4.1.12. `npm audit` reports 0. Steps for an existing site: `docs/agent/upgrade.md` step 3.

## 0.10.16

- **Required upgrade.** The platform now puts the template in the editor for every site, so upgrading downloads nothing. `upgrade.md` tells the AI never to ask the owner to find a file.

## 0.10.15

Security release, required. New migrations: `pending_sign_ups`, `sign_up_by_address`, `no_email_change_undo`. Steps for an existing site: `docs/agent/upgrade.md`.

- **No account exists until the inbox is proven.** Sign-up keeps a pending row for that browser and emails a 6-digit code and a
  link; either one, in that browser, creates the account. A stranger signing up with someone's address can't get in.
  `requireEmailVerification` no longer does anything: confirming is always on.
- **Limits a stranger can spend are gone where they can be.** An address gets one email with a way in per 15 minutes, whoever
  asks, and it stays good for longer than that, so a stranger asking still leaves a working code or link in the inbox. Wrong
  guesses no longer spend a code. **What remains:** typing a 6-digit code has a total per address (10 in 15 minutes, 50 a day),
  because it can be guessed, and a stranger can use that up. So can 20 wrong passwords. The person then uses a link, which has
  no such limit: the sign-up email's, in the same browser, or a reset link, which clears those failures. Every sign-in code email
  carries a reset link, so a stranger's requests can't leave the inbox without one. A browser that has
  signed in to the address has its own budget.
- **Accounts never confirmed:** the first proof of the inbox (a code or an old link) drops the password, sessions, two-step
  sign-in and open links, unless that same browser knows the password and has the code.
- **Every security event ends every way back in** (`end-access.ts`): password reset and change, new email, sign out
  everywhere, suspension. A waiting email change, an old reset link, or a sign-in running at that moment can't outlive them.
- **Email changes:** need the password and the new inbox, and stand once confirmed. One waiting link per account; the old address
  hears at once and can cancel while it waits (`/account/cancel-email/`), then gets a plain notice.
- **Rate limits** are counted by the database, so logging in to your own account can't hide failed guesses. A whole IPv6 /56
  counts as one address. Fewer locks and at most 4 tries each.
- **Notices:** two-step on or off, new recovery codes. Password sign-ins and failed ones are in the audit log.
- **A site changing hands:** a former owner's admin ends within 10 minutes (the platform is asked at each refresh). Admins they
  made stay until the new owner clicks in or the next Deploy.
- `AGENTS.md`, `review.md`: a full security check, run when the owner asks or first goes live. `auth.md`: how to build an admin changing a user's email; `endAccess` and `sendSiteEmail` are exported for it.
- Recovery codes are unbiased and stored keyed (older ones keep working). Common passwords are refused behind numbers, swapped
  letters or repeats. A session can't survive a password change in a refresh race.

## 0.10.14

- **Required upgrade.** The required version is now this one, so a site below it upgrades first, without asking. `upgrade.md` has a step for
  the list page files an upgrade leaves alone (`Base.astro`, `global.css`, `/jobs/`).

## 0.10.13

- **List pages: a static shell, with rows as JSON.** New `src/lib/list-page.ts`: skeleton, filters in the URL, load more,
  empty, no match and error. A filter, a search or "load more" fetches only the data. `/jobs/` is built this way.
- `AGENTS.md`, `performance.md`, `seo.md`: which kind of page to build, including when a short list stays server-rendered.
- **The AI can see what the live database has applied.** A file in the editor, written by the platform on each editor
  Open and after each publish: names and statuses, no rows and no credentials. `database.md` says how to fix a failed migration with it.
- `data-ability` on a prerendered page shows an element to people with that ability, once the browser knows who they are.

## 0.10.12

- **A progress bar at the top of every page while the next one loads,** in the site's own `--accent` colour, on public pages and in the dashboard. It stays hidden on a page that loads fast. New `src/lib/page-progress.ts`.
- `docs/agent/payments.md`: the checkout endpoint lists `idempotencyKey`.
- `AGENTS.md`: on a site below the required version, the AI upgrades as its first step without asking, then does the owner's task. Nothing reaches visitors until they publish.

## 0.10.11

**Required security upgrade. Follow `docs/agent/upgrade.md`:** a plain upgrade leaves `package.json` and `prisma/schema.prisma`, and
this release needs both changed.

- **Nothing charged twice, nothing sold twice.** Every checkout now carries an idempotency key: a double click, a retry
  or a reload gets the same checkout, and an attempt already paid goes to the thanks page. New managed
  `src/platform/idempotency.ts` (`idempotent()`), a new `idempotency_keys` table, `src/lib/idempotency.ts` in the browser, and
  `docs/agent/orders-and-stock.md`: keys, conditional stock updates, unique and exclusion constraints, locks and holds.
- **The database now uses one WebSocket per request, not one HTTPS call per query.** New managed
  `src/platform/db-socket.ts`, used by `getDb()` on Prisma Postgres. A query is ~3 ms (was ~130 ms),
  ~20 ms to open once; 10 awaited reads went from ~1,300 ms to ~40 ms and writes improved the same way. No
  site code changes: every Prisma call works as before, with Prisma's HTTPS driver as the fallback.
  Plain reads overlap on the socket; writes run alone in order, and are never sent twice. Transactions keep
  their own socket. New direct dependencies, exact versions: `@prisma/ppg`,
  `@prisma/driver-adapter-utils`, `pg-types`, `postgres-array` (already installed through Prisma).
  How it behaves: `database.md`.
- **Caching: reads that repeat, in balance.** Every Prisma Postgres query is billed and a cache read isn't, so `cache.md` now opens with
  what each read costs and "Should this be cached?": fix the query first, then cache what many requests read and rarely changes. It walks through deciding for each read by tracing the code, with a table of how caches go wrong, worked
  examples, and the rules that stop old data showing. `AGENTS.md`, `performance.md`, `review.md`.
- **The owner comes only from "View as admin".** A ticket from the dashboard is now the ONE way to hold
  `owner`: on live, staging, the Preview and a local copy with a Site Key. Removed: owner by sign-up, confirmation,
  password reset or emailed code, the first-account rule, `ownerEmails`, `firstUserBecomesOwner`, `SITE_OWNER_EMAILS`
  and `/site-api/health`'s `ownerSetup`. Fixes a takeover: someone who registered the owner's address first kept
  their password when the owner clicked. The owner account is tied to an opaque id, so the site never learns
  the owner's email. It has no password or two-step here, and nobody can suspend or demote it from inside the
  site. When the site changes hands, all admin rights go. **After publishing:** whoever held `owner` becomes
  a normal user and admins stay, so open the admin once with View as admin. A new migration is included.
- **`catch P2002` works on deployed sites.** Prisma's Prisma Postgres adapter throws driver errors as plain
  objects, so a duplicate never became `P2002` and the visitor got a 500 (for example, two sign-ups for one
  address at the same moment). `db-socket.ts` wraps them as Prisma expects, with the socket on or off.
- **Password sign-up and sign-in work on deployed sites.** Passwords were hashed with PBKDF2 at 600,000
  iterations, and the Workers runtime refuses above 100,000: every hash failed with a 500 (Node allows it, so
  tests passed). Now scrypt, N=2^14, r=8, p=5 (OWASP), through `node:crypto`, ~160 ms per hash. Older hashes
  the runtime can verify are re-hashed at the next login. Others count as a wrong password: the person
  signs in by email or resets it. `password.ts`, `auth.md`.
- **Don't use `String[]`.** Prisma's Prisma Postgres driver mishandles scalar lists, over HTTPS too (`database.md`).

## 0.10.10

- **Passwords and email addresses (owner's rule).** A password never leaves the server in any form
  (plain, hashed, encrypted, masked), not even to its own user; resets are by link. Another person's
  email reaches only its owner or a permission-checked admin screen; everywhere else a name or a
  masked `m•••@domain`. In `AGENTS.md` (Never), `security.md` and `review.md`. The managed admin API
  now does it: other admins see `m•••@domain`, and only the site owner can look people up by email.

- **Every task ends with a review.** New `docs/agent/review.md`, run like a skill after every task that
  touched server code or data: authorization first (route by route, owner in the query, 404 for
  another user's id, a test that proves it), injection and input, secrets and abuse, then performance
  (round trips per request, no N+1, parallel reads, cache), ending with a short report. `AGENTS.md`
  makes it rule 6 of every task.
- **One query per read.** `relationJoins` is on in `prisma/schema.prisma` (a nested `select` is one
  SQL join); `database.md` says how an older site turns it on, and to use ONE tagged `$queryRaw` for
  aggregates. Raw SQL only as prepared statements (tagged `$queryRaw` / `Prisma.sql` / `Prisma.join`).
  `performance.md`: at most ~5 sequential round trips per request, no `await` in a loop,
  `Promise.all` for independent reads.

- **Site Cache TTL is required and can be up to 7 days** (1 minute to 7 days). `cache.md` "How long to
  keep it" tells the AI how to choose: long (1–7 days) when a route clears the key on change, short
  (1–60 minutes) when nothing does. An expired value is served for at most 1 minute while one request
  refreshes it. A full cache drops the entries closest to expiring instead of refusing new ones.

- **Site Cache.** A request told to load a missing key that stores nothing (no result, a value the
  cache can't keep, a failed load) now lets the waiting requests go at once instead of after ~300 ms.
  Keys accept long slugs, SKUs, UUIDs and cuid-style ids (only token-shaped parts are refused). The
  fallback in `docs/agent/cache.md` for sites without `src/platform/cache.ts` saves through
  `waitUntil` (it never saved before) and clears a large prefix completely.

## 0.10.9

- **Site Cache.** `src/platform/cache.ts`: `cache.getOrSet(key, ttl, load)`, `get`, `set`, `del`,
  `delPrefix` and `userKey` over the platform's per-site cache (a few ms a read, against ~100–150 ms
  a query). Preview and local use an in-memory stand-in; an outage or a full cache is a miss, never an
  error. `docs/agent/cache.md` says what to cache, the keys and TTLs, what never to cache, and how to
  clear in the route that saves; `AGENTS.md` and `performance.md` point to it. The owner and the
  platform's staff can open cached values, so sign-in secrets (password, token, session, JWT…) are
  refused by the cache.
- **Site Cache hardened.** `getOrSet` serves a just-expired value while one request reloads it,
  waits for a key another request is loading, saves after the answer and never breaks a page (bad
  keys, BigInt, outages; a breaker skips the cache after 3 failures). `del` / `delPrefix` report
  whether they worked and retry. Keys are ids and slugs only (no `@`). The Preview refuses what
  production refuses (`src/platform/cache-guard.ts`). Deleting an account clears that user's keys.
  `cache.md`: shared keys hold only what every visitor sees; dates come back as strings.

## 0.10.8

- **Every task starts from the current rules.** `AGENTS.md` tells the AI to re-read the platform's
  current rules and the topic doc before each task, build what the owner asked by them, and bring code
  the task touches up to a newer rule when it matters (security, data, a broken or slow page).
- **Topic docs: the current copy first.** `AGENTS.md` points the AI to the platform's current topic
  docs (the editor's docs folder, else the site's live docs address) before this repo's
  `docs/agent/`, which is only as new as the site's last upgrade.

## 0.10.7

- **Currencies from the owner's payment providers.** `npm run platform -- prices currencies` lists
  the currencies a new price may use (and which only take one-time payments). A price in another
  currency is refused (422 `E_SITE_PAYMENTS_CURRENCY_NOT_TAKEN`); `docs/agent/payments.md` says to
  check first, and to ask the owner when no provider is connected yet.

## 0.10.6

- **Free trials need the buyer's email.** A price with a free trial starts on the payment
  provider's own page, and the checkout must name the buyer: send `email` (a signed-in buyer's
  is sent for you). Without it the checkout answers 422 `E_SITE_PAYMENTS_EMAIL_REQUIRED`.
  `CheckoutRequest` takes `email`; `docs/agent/payments.md` says so.

## 0.10.5

- **Real plans while you build.** `npm run platform -- plans` shows the owner's client plans
  (their own website only), and `--write` saves them to `src/content/plans.json`, so a pricing
  section's fallback holds the real plans in the Preview too. `docs/agent/plans-catalogue.md`
  says to run it first and never invent plans.

## 0.10.4

- **Price minimums.** A paid price must be at least the currency's minimum (1 USD, 10,000 IDR,
  100 JPY…; 422 `E_PRICE_BELOW_MINIMUM`) and whole in IDR and ISK (422 `E_PRICE_NOT_WHOLE`).
  `docs/agent/payments.md` says so.

## 0.10.3

- **Every payment opens without leaving your site.** The checkout's `embedded` answer now has a
  `kind`: `element` (the provider's form on the page, Stripe), `popup` (the provider's popup over
  the page, Razorpay: closed, Pay opens the same one again) or `window` (the provider's page in a
  small payment window, Xendit and PayPal: the page waits, checks the checkout and goes to the
  thanks page once paid). `embedded` is always there; the old `checkoutUrl` redirect is gone.
  `Base.astro` calls `notifyPaymentOpener()` so a return page loaded inside the payment window
  hands back and closes.
- **One checkout session.** `src/lib/checkout-session.ts` (`CheckoutSession`: `load()`,
  `selectGateway()`, `continue()`, `subscribe()`; and `openCheckout(result, {onDismiss})`) drives
  the checkout island over the site's own routes (`src/lib/checkout-transport.ts`); the same file
  ships in the static template. Tested in `tests/checkout-session.test.ts`.
- **A pricing section.** `<PriceList />` (`src/components/payments/PriceList.astro`) shows the
  catalogue's prices with a Buy / Subscribe button each, or "Coming soon" while the site can't
  take payments. `docs/agent/payments.md` › Selling, in three steps.
- **The buyer chooses how to pay.** With more than one payment provider that takes the price,
  `/checkout/?price=…` lists them (`listGateways()`, `GET /site-api/checkout/gateways`) and posts
  the choice as `gateway`. A buyer who already had the free trial is asked to continue without it
  (`noTrial`, 409 `E_SITE_PAYMENTS_TRIAL_USED`).

## 0.10.2

- **The payment form on your page is now the usual checkout.** The platform answers `embedded`
  for every site whose gateway takes inline payments (Stripe, Razorpay), not only sites on an
  agency's own domain; the Buy button already sends those to `/checkout/?id=…`. Xendit and PayPal
  still open the provider's own page. A gateway the form has no driver for shows a clear message
  instead of a blank form. Docs and one message: no change to your code.
- **Plans that can't be bought yet show "Coming soon".** The live plans answer has
  `checkoutOpen` (and `opensLaterReason`): while it is `false`, a pricing section shows paid
  plans with a "Coming soon" state instead of a Start link; free plans keep theirs.
  `docs/agent/plans-catalogue.md` › Not open yet. Docs only: no change to your code.

## 0.10.1

- **Calling other services.** Deployed server code may now call public APIs (a payment provider,
  mail, SMS, AI, a webhook out) with keys the owner adds as site secrets
  (`config.ownerSecret('NAME')`); the platform's internal network stays unreachable. Rules and a
  checklist: `docs/agent/security.md` › Calling other services; inbound webhooks verify the
  sender's signature (A08). Docs and comments only: no code change.

## 0.10.0

- **Payments, built in.** Sell anything with `<BuyButton price="<key>" />`
  (`src/components/payments/`): one-time purchases and subscriptions, a hosted checkout or, for
  sites on an agency's own domain, an embedded payment form (`EmbeddedCheckout`, its gateway's
  hosts added to that one page's CSP). Prices live in the site's catalogue and are referenced by
  key, never by amount; `npm run platform -- prices` lists them and `prices add` creates sandbox
  ones from the editor. Everything outside the live site is sandbox; the live site switches to
  real payments by itself when the owner connects a live gateway (`TestModeBadge` until then).
  Guide: `docs/agent/payments.md`.
- **Orders and memberships in the Site Database.** A new migration adds `orders`, `memberships`
  and `payment_events` (`// payments (MANAGED)` in `prisma/schema.prisma`). The platform's signed
  payment events arrive at `/site-api/_platform/payments` (`src/platform/payments.ts`, same
  signature as job deliveries, each event handled once) and call your hooks in
  `src/server/payments-hooks.ts`, which record them by default. `/thanks/` confirms a payment
  itself, so it works in the Preview too.
- **Members-only content**: `requireMembership([...keys])` for routes and `pageMembership()` for
  on-demand pages (`src/server/memberships.ts`); `GET /site-api/memberships` and
  `POST /site-api/memberships/:id/cancel` for a member's own screen.
- **Site API:** `POST /site-api/checkout` (also a plain form post without JavaScript, guarded by
  the new `formCsrf`) and `GET /site-api/checkout/:id`. Run `npm install` (adds
  `@stripe/stripe-js`) and apply the migration.
- `config.ownerSecret(NAME)` reads a secret the owner added, for a direct customer's own payment
  provider (`payments.md` "Your own provider instead").

## 0.9.0

- **A finished admin dashboard, on its own UI kit.** `src/portal/ui/` is the kit every screen is
  built from: `PageHeader`, `Card`, `SettingRow`, `Stat`, `DataTable` + `LoadMore`, `Badge`,
  `StatusBadge`, `Person`, `Avatar`, `Button`, `IconButton`, `Menu`, `Modal`, `Drawer`,
  `useConfirm()`, `useToast()`, `Tabs`, `SegmentedControl`, form controls (`Field`, `useForm`,
  `Select`, `Checkbox`, `Switch`, `RadioCards`, `SearchInput`, `PasswordInput`), `Notice`,
  `EmptyState`, skeletons, `Sparkline`, `BarChart`, `ProgressBar` and 47 inline icons. The
  shell has the site's logo, icons in the nav, a theme menu (light, dark, device) and a user
  menu; the overview has a setup checklist; users, roles, activity, jobs and account are
  rebuilt on the kit. `/dashboard/components` shows every piece in the Preview (dev only).
  Rules: `docs/agent/ui.md`. `src/portal/ui.tsx` is now the folder `src/portal/ui/` (same
  imports, `from '../ui'`); `Avatar`, `ErrorNote` and `Stat` moved there from `shared.tsx`.
- **The dashboard is at `/dashboard`.** `/portal/*` redirects there with its query string, so
  the dashboard's one-click owner sign-in, old links and bookmarks keep working. The folder stays
  `src/portal/`.
- **One set of design tokens** in `src/styles/global.css` for the website and the dashboard,
  light and dark, with `data-theme` to force one: rebrand with `--accent`. The dashboard's
  styles moved to `src/styles/app.css`, loaded only by `App.astro`.
- **A new home page**: split hero with a product picture, features, how it works, the blog,
  live open roles, FAQ and a closing call to action; a cleaner header and footer.
- **Production guides**: `security.md` maps the OWASP Top 10 (2025) and the API Security Top 10
  onto this app; `roles-and-permissions.md` covers deny by default, row-level and team
  scoping, field rules and escalation; `database.md` covers column types, constraints,
  indexes, safe migrations and deletion; `performance.md` covers Worker budgets, caching,
  bundle size and Core Web Vitals.
- **Admin API:** `GET /site-api/admin/roles` gives each role `members` (`{count, more}`: up to
  100, one bounded query for all roles); `GET /site-api/admin/audit` names the person acted on
  (`targetName`). The Users screen can turn off a user's two-step sign-in (lost phone).

## 0.8.2

- **The site builds again.** Four password fields in the portal's account screen
  (`src/portal/screens/account.tsx`) had escaped quotes (`field(\'password\')`) that stopped
  `npm run build`. They are plain quotes again.
- **Integration tests, step by step.** The README now says how to start a throwaway Postgres,
  migrate it and point `TEST_DATABASE_URL` at it.

## 0.8.1

- **A previous owner loses `owner` at once.** When a deploy changes the owner list (the site
  changed hands), the account holding the owner seat with an address no longer on the list loses
  `owner` on the first signed-in request after it, without waiting for the new owner to sign in
  (`src/platform/auth/owner-seat.ts`). Its account and other roles stay; the seat is free for the
  next owner address. Owners you added by hand in Users are not touched: review them.

## 0.8.0

- **File storage.** Photos, documents, audio and video people upload, kept by the platform
  (`docs/agent/files.md`). Server helpers in `src/platform/files.ts` (`createUpload`,
  `completeUpload`, `fileUrl`, `deleteFile`, `listFiles`, `storageUsage`, `publicFileUrl`), the
  browser's `putFile` in `src/platform/files-browser.ts`. Uploads go to a one-time path on the
  site's own address, so the CSP is unchanged for them; the owner adds a storage pack and turns it on in the
  dashboard. In the editor Preview and on your machine the middleware hands `/__platform/files/*`
  to the platform.
- **Audio and video from https.** The CSP now has `media-src 'self' https: blob:` (stored files
  play from their signed links), like `img-src`.

## 0.7.0

- **Client navigation on public pages.** `<ClientRouter />` (Astro) in `Base.astro`: a click
  swaps the next page in without a reload (prefetched first), focus moves and the new title is
  announced; every page is still real server-rendered HTML. `/portal` has no router, so a link to
  it stays a full load. Page scripts now run on `astro:page-load` and return early on other
  pages: if you added a `<script>` of your own, do the same (`docs/agent/performance.md`
  "Scripts with the ClientRouter"), and keep `history.state` when you call `replaceState`.
- **Background jobs: times are to the minute.** A job due less than 60 s ahead runs now; the first
  retry waits 1 minute (then 2 min, 10 min, 1 h). A site may add 10 jobs a minute by default
  (`E_JOBS_RATE_LIMITED`, 429); a paused site's sends get `E_JOBS_PAUSED` (423)
  (`docs/agent/background-jobs.md`).


## 0.6.0

- **The admin signs in with an emailed code.** `/account/login/` now sends a 6-digit code first
  (10 minutes, one use); "Use a password instead" stays for accounts that set one. The site's
  owner addresses (`SITE_OWNER_EMAILS`) get their admin accounts made for them, with no password,
  before their first code: nobody needs to sign up. New table `sign_in_codes` (migration
  `20261026120000_sign_in_codes`, additive).
- **One click still asks for two-step sign-in.** "Open live portal" from the dashboard now goes to
  the authenticator code step when the admin turned two-step sign-in on (it used to skip it).
- **The portal opens signed in from the editor Preview.** `/portal/?owner_ticket=…` (the Preview's
  shield) signs the owner in with a fetch, since the Preview can't keep a page-load session.
- **Neutral platform names.** Nothing in the site's code, variables, headers or paths names the
  company that hosts it. Rename these in your own `.env` and code:
  `SITE_KEY`, `SITE_URL`, `SITE_PREVIEW`, `SITE_OWNER_EMAILS`, `SITE_JOBS_SECRET` (each was the
  old prefixed name), `SITE_DIR` for `npm run platform`.
  Background jobs arrive at `POST /site-api/_platform/jobs`, signed in `x-site-signature`.
  Site Keys start `stk_`. Installed apps keep their records in `.platform/apps/`.

## 0.5.0

- **Sign-in works on the live site.** The session and CSRF cookies are now `__Host-site_at`,
  `__Host-site_rt` and `__Host-site_csrf` (`site_at`… on your machine). The old names were the
  platform's own, which the platform edge removes before a request reaches a site, so a deployed
  site saw every signed-in visitor as signed out.
- **Background jobs reach the live site.** Deliveries come to `POST /site-api/_platform/jobs`,
  signed in `x-site-signature` (was the old prefixed path and `x-platform-*`, which the edge also removed).
- Platform variables are the platform-only names: `SITE_URL`, `SITE_PREVIEW`,
  `SITE_OWNER_EMAILS` (were the old prefixed names). Rename them in your own `.env`.
- **One-click owner sign-in.** "Open admin" in the dashboard signs an owner address
  straight into `/portal` as owner, with no sign-up and no email (`GET /site-api/auth/owner`,
  `src/platform/auth/owner.ts`). The owner role now follows the owner list: when the account
  holding it is no longer an owner address, the next owner address to sign in takes it over and
  the old holder loses `owner`.
- **Two-step sign-in**: an authenticator app (TOTP, QR code) with 10 one-use recovery codes, set
  up in `/portal/account`. With it on, sign-in asks for the code after the password. Admins can
  switch it off for someone who lost their phone (Users).
- **Account**: change the email address (a link to the new address; the old one is told),
  signed-in devices (sign one out), and delete the account (not the last owner).
- **Roles**: a permission is ONE entry in `CATALOGUE` (`src/server/permissions.ts`): its row,
  default roles, `/me` ability and the `Abilities` type follow. `requirePermission(code, {orOwn})`
  and `can(c, code, {ownerId})` enforce "own records only"; `pagePermission()` gates an SSR page.
- **Instant navigation**: public pages prefetch on hover (nav links when visible) and use
  cross-document view transitions; the portal preloads a screen and its data on hover, caches
  reads for 30 s, code-splits every screen, restores scroll, and sets the tab title and focus
  per screen. JSON-LD: `WebSite`/`Organization`, `BlogPosting`, `JobPosting`.
- robots.txt only disallows `/site-api/`, so crawlers can read the `noindex` on account and
  portal pages.
- New migration `20261026090000_account_security` (additive: two-step columns, `email_changes`,
  `recovery_codes`). New dependency `uqr` (QR codes, no dependencies of its own).

## 0.4.2

- Sign-in, owner role: owner now goes only with a password chosen through an emailed link.
  Before, someone who registered the owner's address first (with their own password) became
  owner the moment the real owner clicked the confirmation mail. Now confirming an owner address
  drops the registered password, ends its sessions and emails a link to choose one; that link
  (or Forgot password) claims owner, so a squatter can no longer lock the owner out either. With
  `requireEmailVerification: false`, registering an owner address no longer makes anyone owner
  without proof. Signing up again on an unconfirmed address keeps neither sign-up's password and
  kills its older confirmation links; confirming the new link emails a link to choose the
  password, so whoever holds the inbox sets it (a late sign-up can no longer replace the real
  person's password, nor an early one keep the squatter's). Two sign-ups at the very same moment
  are handled the same way (the one that lost the race used to leave the other's password in place).
- Rate limits: each attempt takes a per-scope advisory lock, is recorded and then checked, so a
  burst of parallel requests gets exactly the allowance through (`takeAttempt()`; the
  `AttemptStore` interface gained `settle`, `discard` and an optional `exclusive`, and `record`
  answers the row id). A busy lock is tried, not waited on: a waiter gives its database connection
  back, retries for up to 2 seconds and is then refused like any rate-limited attempt, so a burst
  on one IP can't use up the Site Database's connections.
- Confirm email: when an owner address must choose its password first, the page points to the
  inbox instead of showing a Sign in link that could not work.
- Passwords: PBKDF2 at 600,000 iterations (was 210,000); older hashes re-hash at the next login.
- Sessions: "Sign out" on one device ends that device's access token at once (the session
  lookup also checks the sign-in is not revoked), not up to 10 minutes later.
- Forgot password and resend answer before looking the account up (no timing difference); a
  suspended account cannot confirm its email; two owners removing each other at once can no
  longer leave a site with no owner; a signed but malformed job delivery is a 400, not a 500.
- Background jobs, replay guard: with a Site Database, a delivery already taken (same job and
  try) is remembered in the new managed `job_deliveries` table, so a replayed copy runs nothing
  on any Worker instance, not only the one that took it (migration
  `20261023080001_job_deliveries`). Without a Site Database, or before the migration ran, it is
  still per instance. The guard uses raw SQL, so it works whether or not your client has the
  model.
- Upgrading: `prisma/schema.prisma` is yours. If `upgrade` lists it as differing, copy the
  `model JobDelivery { … @@map("job_deliveries") }` block from this release into it (next to
  the other managed models) BEFORE `npx prisma migrate dev`, then `npx prisma generate`.
  Without the model, `migrate dev` sees a table the schema does not have and proposes a
  migration that drops `job_deliveries`: never apply that one (delete it and add the model).

## 0.4.1

- Background jobs, safer delivery: a list named like a built-in (`constructor`, `tostring`) no
  longer finds a handler it never had; a delivery body over 64 KB is refused even without a
  `Content-Length`; on your machine and in the Preview a failed job says how many tries its
  list really has (`background.json` `retries`).
- Background jobs, secret replacement: a delivery may carry two signatures (`v1=…,v1=…`) while an
  owner's replaced jobs secret waits for the next publish; either one verifies. A copy of a
  delivery this Worker already took (same job and try) runs nothing.
- Docs (`docs/agent/background-jobs.md`): a `key` stays with a waiting job however far ahead it
  was sent (so `cancelJob` by key always reaches it); jobs at once per site by plan; at most 100
  lists per site (`E_JOBS_TOO_MANY_LISTS`); a later job does not hold its ordered group.

## 0.4.0

- Background jobs: do something later, on a schedule, with retries, run and watched by
  the platform (`docs/agent/background-jobs.md`). New managed `src/platform/background.ts`
  (`sendJob`, `sendJobs`, `cancelJob`, `defineBackground`, `DontRetry`); your handlers in
  `src/server/background.ts`; schedules and list settings in `background.json`;
  `npm run platform -- jobs` checks both. The platform delivers each job to
  `POST /site-api/_platform/jobs`, signed with the new platform secret `SITE_JOBS_SECRET`
  (`config.jobsSecret`); `src/pages/site-api/[...path].ts` answers it before the Site API. In the
  editor Preview and on your machine, jobs run locally, right away, with a log line.
- Ordered lists: `"ordered": true` in `background.json` + `sendJob(…, {group})` run one job at a
  time per group, in send order (`job.group` in the handler).
- Upgrading: `src/pages/site-api/[...path].ts`, `src/server/background.ts` and `background.json`
  are yours: add them as in this release if `upgrade` lists a conflict.

## 0.3.1

- Preview: sign-in works in the editor Preview. Its gateway drops every `Cookie` and
  `Set-Cookie` header, so every form there failed with "This form has expired". Now, in the
  Preview only (`SITE_PREVIEW=1`), the new `previewCookies` middleware (mounted first in
  `src/server/app.ts`; `src/platform/auth/preview-cookies.ts`) mirrors the auth cookies into
  `x-ezs-preview-set-cookie` and reads them back from `x-ezs-preview-cookie`.
  `src/platform/browser.ts` keeps them for the tab in `sessionStorage` and sends them on every
  `siteFetch`. CSRF, refresh rotation and sign-out work unchanged. The live site never sends or
  reads those headers: its cookies stay `__Host-`, HttpOnly and Secure.
- Preview: `/portal` starts the app even when the server sees no session (Preview only), and
  the portal shell sends a signed-out visitor to `/account/login/?next=…` (everywhere). On
  every page, `<Base>` fills the visitor in in the browser when the server could not see them.
  `useMe()` refreshes an expired session once instead of showing the portal signed out.
- Preview: `npm run build` no longer breaks the running Preview. The build rewrote the dev
  server's Vite dependency cache (`node_modules/.vite/deps_ssr`) under it and every page
  answered 500 until the dev server restarted. Builds now use their own cache
  (`node_modules/.vite-build`, a small integration in `astro.config.mjs`).
- Error pages: new `src/pages/500.astro`. A page that throws on the live site now shows a
  page (500, `noindex`, security headers) instead of an empty answer. It is left out of the
  sitemap.
- Jobs: a database outage is a 503 (`Retry-After: 60`, "not available right now"), no longer a
  404 that search engines drop: `/jobs/<slug>/` tells "missing" (404) from "could not read"
  (503), and `/jobs/` answers 503 with its notice. `/sitemap.xml` is cached 5 minutes instead of
  an hour when the jobs could not be read.
- Account emails link to the trailing-slash pages (`/account/verify/?token=`,
  `/account/reset/?token=`, `/account/login/`): no redirect. Old links still work.
- Local dev: `prisma.config.ts` reads `.env` when there is one (the Prisma CLI does not by
  itself), so `npx prisma migrate dev` works on your machine as the README says. Variables
  already set (the editor, the Build) win over the file.
- Agent docs: `database.md` adds `npx prisma generate` after `migrate dev` (Prisma 7 no longer
  runs it; the new model is `undefined` until then) and notes that `--create-only` applies
  pending migrations; `site-api.md` says what the notes recipe needs; `publishing.md` explains
  the Preview's header-carried cookies and that relayed email links open the LIVE site;
  `AGENTS.md` lists the error pages, the 503 rule for detail pages, the data-file-first rule for
  collections and `siteFetch()` over plain `fetch`.
- Tests: `tests/preview-cookies.test.ts` (unit) and `tests/integration/preview.test.ts`
  (register → verify → login → refresh → logout behind a cookie-dropping gateway; CSRF still
  enforced; the header ignored off the Preview). The harness's `Browser` takes
  `gateway: 'preview'`.

## 0.3.0

- Security: on the live site the owner role is claimed ONLY by an owner address: `ownerEmails`
  plus the new platform var `SITE_OWNER_EMAILS` (the account owner's email, set at each
  Publish; `config.ownerEmails`). With no owner address, nobody becomes owner (no first-sign-up
  claim): a warning is logged, `/site-api/health` answers `ownerSetup: false` and the portal
  overview shows a setup notice. Local dev and the editor Preview keep the first-account claim.
  New `ownerClaimMode()` / `ownerEmailsFor()` in the auth core; `config.production`.
- Security: `BrandMark` no longer uses `style=""` attributes, which the CSP blocked (a console
  error on every page and unsized marks); sizes are classes (`.brand-size-<n>`).
- SEO: `<Base>` writes a meta description on every page (default `SITE.description`, new in
  `src/content/site.ts` with `lang` and `url`), a canonical URL, `og:site_name`, `og:type`,
  `og:description`, `og:url`, absolute `og:image` (+ alt), Twitter card tags and, on posts,
  `article:*` times. The address comes from the new `src/lib/seo.ts` (`SITE.url`, else
  `config.siteUrl`). The 404 renders are `noindex`.
- New routes: `/sitemap.xml` (on request, `Cache-Control: public, max-age=3600`: public pages
  found automatically, posts, the newest 1000 open jobs via the new indexed
  `GET /site-api/jobs/sitemap`), `/robots.txt` (prerendered; disallows `/account/`, `/portal`,
  `/site-api/`) and `/rss.xml` (prerendered, 20 newest posts). `<head>` links the feed and the
  sitemap; the footer links the feed.
- URLs: public links end with `/` (`/about/`, `/blog/<slug>/`, `/jobs/`, `/account/login/`…),
  where prerendered pages are served, so a click no longer costs a 307 redirect; the
  `/account` redirect targets `/account/login/`.
- Performance: `/jobs` and `/jobs/<slug>` read the jobs in parallel with `pageContext()` (no
  waterfall). Blog covers may be files in `src/assets/` (now preferred), rendered by
  `src/components/Cover.astro` through `astro:assets` `<Picture>`; `imageService` is now
  `'compile'` (optimised at build for prerendered pages, passed through at runtime).
- Jobs: a slug taken meanwhile (unique violation) retries with a random suffix instead of
  failing; `manage` and `sitemap` are never job slugs.
- Accessibility: a "Skip to content" link and `<main id="main">` on every page, a focus ring on
  links, job titles are `<h2>` under the page's `<h1>`, a default `/favicon.svg`.
- Agent docs: new `seo.md`; `database.md` gains "Connections (serverless)" and FK-index rules;
  `performance.md` covers parallel page reads, caching headers and build-time images (Lighthouse
  target 95); `security.md` forbids `style=""`; `AGENTS.md` adds collection, model and image
  recipes and a "Never" list.

## 0.2.0

- Template source: `template.json` `repo` is now `file:templates/astro-app` (a folder in an
  the platform checkout; no published repository yet). `npm run platform -- check|upgrade` read it
  (`$SITE_DIR`, `--from DIR`; `--base DIR` for a 3-way merge), `owner/name` GitHub repos
  still work. `.wrangler/` and `.platform/` are never part of an upgrade.
- Agent docs: platform facts (the Site API and email endpoints, the Site Key's env name and
  prefix, the site's free address, email kinds and relay limits) are platform-filled
  placeholders, so they always match the platform that renders them. `auth.md` states the email
  relay limits.
- `.env.example`, `src/env.d.ts`, `src/platform/config.ts`: `SITE_URL` is the site's own
  address (no hard-coded host). Example job data is neutral.

## 0.1.0

First the platform release.

- A site stands alone: it owns its users, sign-in and data. Platform secrets `JWT_SECRET` and
  `SITE_KEY` (the Site Key); platform calls go to `SITE_URL`.
- Site-owned auth in the managed core (`src/platform/auth/`): users, roles, permissions,
  refresh-token families, password resets, email verifications, rate-limit ledger, audit log
  (migrations `20261019090100_site_auth`, `20261019090200_seed_roles`).
  - PBKDF2-SHA256 210k passwords (versioned hash strings, rehash on login), HS256 access tokens
    (10 min), opaque rotating refresh tokens with reuse detection, `session_version` revocation.
  - `__Host-` HttpOnly Secure SameSite=Lax cookies, same-origin guard + double-submit CSRF.
  - Rate limits with exponential backoff per email+IP, email and IP.
  - Account emails relayed by the platform (`POST /api/site/v1/emails`).
  - Seeded roles `owner`, `admin`, `member`; first confirmed account becomes owner
    (`ownerEmails` to restrict); anti-escalation in the admin API.
- Blog as an Astro content collection: Markdown in `src/content/blog/` (schema in
  `src/content.config.ts`), prerendered `/blog` and `/blog/<slug>`; the platform blog API and
  `/site-api/posts` are gone (the platform has no blog/CMS API).
- Pages `/account/login`, `/register`, `/forgot`, `/reset`, `/verify`; portal screens Account,
  Users, Roles, Activity (plus Jobs).
- No borrowed sessions, no members directory, no uploads (no site storage yet), no `notes`
  example table.
- Security headers on every response, Astro CSP with hashes, `public/_headers`, 64 KB body limit.
- `docs/agent/*.md`: auth, roles and permissions, security (OWASP Top 10), performance, database,
  Site API, publishing. Managed like `src/platform/`.
- Unit tests (`npm test`): password hashing, JWT, refresh rotation and reuse, rate limits,
  codenames, cookies, input. Integration tests (`TEST_DATABASE_URL=… npm test`): the real Site
  API on Postgres — register/verify/login, owner claim, enumeration, refresh rotation and reuse,
  logout/logout-all, forgot/reset, change password, rate limits, CSRF, admin anti-escalation.
- `getDb()` picks the driver by host: Prisma Postgres (`adapter-ppg`) or plain Postgres
  (`adapter-pg`, local stand-in and tests). Test-only Node client generator.
