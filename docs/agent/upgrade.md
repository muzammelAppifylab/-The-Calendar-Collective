---
title: Upgrading a site to the current template
read-when: this site's template.json is older than the required version in AGENTS.md, says astro-static (a website turned into an app), or the owner asks to upgrade
---
A site's code stays as it was built. Rules reach it at once, but fixes only reach it through an upgrade and a
Publish. Below the required version, upgrade as your first step without asking (`AGENTS.md`). Nothing reaches visitors until they publish.

## Steps
Start with a clean git tree: commit what's there. Never stash: Publish ships the working copy, so stashed work would be left out of it.
1. Apply the template. In the editor, the platform puts it in `{{TEMPLATE_ZIP}}` when the editor opens. If it isn't there yet, wait a few seconds and look again:
   ```bash
   rm -rf /tmp/site-template
   mkdir /tmp/site-template && unzip -q {{TEMPLATE_ZIP}} -d /tmp/site-template
   npm run platform -- upgrade --from /tmp/site-template
   ```
   If its `template.json` is still below the required version, or the file never arrives, treat it as "If it can't finish" below. Never ask the owner to download or find anything: they have nowhere to get it. Plain `npm run platform -- upgrade` fails with `no template folder`: always pass `--from`.
   A developer on their own machine: merge the newest release tag instead ("On a developer's own computer" below), then continue at step 2. `npm run platform -- check` says whether a newer release is out.
2. It replaces the managed files, adds new ones, and lists what it left as it was. Go through that list. Keep this site's own changes.
   **Check its `added` list first.** A page or content file there is one this site deleted or never had. Delete anything added under `src/pages/`, `src/content/`, `src/assets/` or `public/`, unless a step below names it or the build needs it. A visitor must never see a page the owner didn't ask for.
3. **Every upgrade, whatever version this site is on**, because `package.json` and `prisma/schema.prisma` are usually on that list. A site on 0.10.11 can still be missing some of it. Skip what's already there:
   - `package.json` → `dependencies`, these exact versions: `"@prisma/driver-adapter-utils": "7.10.1"`, `"@prisma/ppg": "1.0.1"`,
     `"pg-types": "4.0.2"`, `"postgres-array": "3.0.4"`. On another Prisma version, move Prisma to the template's first.
   - `prisma/schema.prisma`:
     - in `model User`: `platformOwnerId String? @unique @map("platform_owner_id") @db.VarChar(64)`
     - in `model AuthState`: `ownerEnvId String? @map("owner_env_id") @db.VarChar(64)`
     - in BOTH `generator` blocks: `previewFeatures = ["relationJoins"]`
     - the new `model IdempotencyKey`, copied whole from `/tmp/site-template/prisma/schema.prisma`
   - Packages with known security problems (0.10.17, 0.10.26, 0.10.33). `package.json` → `devDependencies`: `"vitest": "4.1.12"`; and at the top
     level, next to `dependencies`, `"overrides": { "effect": "3.22.5", "ws": "^8.23.0" }` (merge them into this site's `overrides` if it
     has one; `prisma` pins an `effect`, and the Cloudflare build tools a `ws`, with a known problem). Then, after `npm install`
     in step 9, run `npm audit fix` (never `--force`) and `npm audit`: it must report no high or critical problem. If one is left, it comes
     from a package this site added: update that package to a version without it, or tell the owner which package it is.
   - The new migration folders arrive with the upgrade. Never edit them.
   - Checkout keys, so a double click or a retry can't start a second checkout. Copy these five from `/tmp/site-template/`; if this site
     changed one, bring the `idempotency` and `paid` lines into its copy instead: `src/lib/idempotency.ts`, `src/lib/checkout-session.ts`,
     `src/lib/checkout-transport.ts`, `src/lib/buy-button.ts`, `src/server/routes/checkout.ts`.
   - The page progress bar, for an older site (an optional extra, skip it if it clashes): copy `src/lib/page-progress.ts`, the `.page-progress` block at the end of `src/styles/global.css`, and the `installPageProgress` lines in `src/layouts/Base.astro` and `src/portal/PortalApp.tsx`.
   - Anything this site charges, books or limits with its own code: bring it up to `docs/agent/orders-and-stock.md`, and tell the owner what you changed.
   - In this site's own code, remove anything that makes an owner: `ownerEmails` in `src/server/auth-settings.ts`, a hardcoded address,
     a seeded admin, a read of `SITE_OWNER_EMAILS` or `config.ownerEmails`. To email the owner, send to an address they saved in the app's settings (`email.md`).
   - A `String[]` column: move it to a related table or `Json` (`database.md`).
   - The template's own tests: copy them over, because old copies check old behaviour: `cp -R /tmp/site-template/tests/. tests/`. Tests this
     site added stay. If it changed one of the template's tests, redo that change after copying.
4. **Coming from below 0.10.13.** The upgrade adds `src/lib/list-page.ts`, but usually leaves these for you. Skip what's already there:
   - `src/layouts/Base.astro`: the `preloadData` prop and its `<link rel="preload">` line, copied from `/tmp/site-template/src/layouts/Base.astro`.
   - `src/styles/global.css`: the `.list-skeleton` block and its `@keyframes`, copied from the end of the template's copy. If this site's colours differ, keep its own `--line` value.
   - `src/pages/jobs/index.astro`, if this site has one. Unchanged from the template: copy the template's. Changed: convert it to a list page (`performance.md` "List pages") and keep this site's words and look. Then remove `prefetch: false` from the Jobs link in `src/content/site.ts`.
   - `tests/list-page.test.ts` checks the template's `/jobs/` page. If this site changed or removed that page, change those checks to match.
   - Any other long list this site has stays as it is until a task touches it.
5. **Coming from below 0.10.15** (sign-up now needs a code, and no account exists before it). The migration arrives with the upgrade. Skip what's already there:
   - `src/pages/account/verify.astro`, `src/pages/account/register.astro`, `src/pages/account/cancel-email.astro`, `src/lib/account.ts`, and the `needsCode` lines in `src/pages/account/login.astro`. Unchanged from the template: copy them. Changed: keep this site's look, and bring across the code form and the flow.
   - Any page or portal screen of this site's own that posts to `/site-api/auth/register` must then send the person to `/account/verify/`. An old form would only show a message, with nowhere to type the code, though the link in the email still works in that browser.
   - Delete `tests/rate-limit-lock.test.ts`: the template removed it, and it fails against the new limits.
   - `requireEmailVerification` in `src/server/auth-settings.ts` no longer does anything: delete it. Search this site's code for `verify_email`, `email_unverified` and `/register`, and bring anything that uses them up to `auth.md`.
6. **Coming from below 0.10.18** (local development mode, a safer sample seed). The managed files arrive with the upgrade; these are left to you. Skip what's already there:
   - `prisma/seed.sql`: unchanged from the template's old copy (sample jobs, `WHERE NOT EXISTS (SELECT 1 FROM "jobs")`): copy `/tmp/site-template/prisma/seed.sql`. Changed by this site: keep its rows, and make it follow `database.md` "Seed and tools": `BEGIN;` … `COMMIT;` around it, a `DO $$ … $$` block first that stops with `RAISE EXCEPTION` when this site's real data is there, and inserts that are safe twice. No seed: nothing to do.
   - `.env.example` and `README.md`: if this site still has the template's, copy the template's `SITE_KEY` and `JWT_SECRET` comments and the README's "Building it on your own computer" part. A site that rewrote them: leave them.
   - `AGENTS.md` (and `CLAUDE.md`, `GEMINI.md`): the upgrade leaves them, but they are the template's rules. Copy the template's. If this site added rules of its own to `AGENTS.md`, add those lines back at the end. An app built for the store keeps all three exactly as the template has them (its own notes go in `README.md`).
   - `package.json` → `scripts`: add the template's `check`, `setup`, `db:migrate`, `db:seed` and `dev-admin` lines where this site has none of that name.
   - `docker-compose.yml`, `.nvmrc` and `.editorconfig` arrive as new files (the local database, the Node version, editor settings): keep them.
   - `tests/local-dev.test.ts` arrives with the tests in step 3.
7. **Coming from below 0.10.19** (the template's own files are checked). The upgrade adds `scripts/managed-files.json` (this release's
   list of the template's own files) and `.gitattributes` (LF line endings, also on Windows): keep both. Then:
   - `AGENTS.md`: the upgrade leaves it; copy the template's (`cp /tmp/site-template/AGENTS.md AGENTS.md`). If this site added rules
     of its own to it, add those lines back at the end. An app built for the store keeps it exactly as the template has it.
   - Run `npm run platform -- check --from /tmp/site-template`. It lists any of the template's own files that differ from this release
     (`src/platform/`, `docs/agent/`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `template.json`, `CHANGELOG.md`, `scripts/`): copy each
     one from `/tmp/site-template/` (keep this site's own lines of `AGENTS.md` at its end, as above). "Windows line endings":
     `git add --renormalize .`, then check again.
8. **Coming from below 0.10.20** (clearer steps on a developer's own computer). The upgrade leaves these; skip what's already there:
   - `AGENTS.md`: copy the template's (`cp /tmp/site-template/AGENTS.md AGENTS.md`). If this site added rules of its own to it, add
     those lines back at the end. An app built for the store keeps it exactly as the template has it. `CLAUDE.md` and `GEMINI.md` are unchanged.
   - `tests/integration/account-security.test.ts` arrives with the tests in step 3.
   - `src/server/permissions.ts`: only its top comment changed (a new permission also gets its line in `tests/permissions.test.ts`).
     Keep this site's file; copy the comment if it still has the template's.
   - `README.md`: if this site still has the template's, copy the template's "Setting up, step by step", "Staying up to
     date" and "Troubleshooting" parts. A site that rewrote it: leave it.
   **Coming from below 0.10.21** (lists in raw SQL). The upgrade brings the fix itself (`src/platform/db-socket.ts`) and its tests
   (`tests/db-socket.test.ts`, with the tests in step 3). In this site's own code: a route that reads a page of ids and then the
   rows for them becomes ONE statement (`database.md`, "Don't fetch ids, then fetch rows by those ids"); a helper of its own that
   builds an array literal (`pgArray`) still works and can stay.
   **Coming from below 0.10.22** (uploads go straight to storage). The upgrade brings `src/platform/files.ts` and
   `files-browser.ts` (managed). In this site's own code, for every page whose browser code calls `putFile()` (a page, or the
   portal page that hosts an upload screen): add `await allowFileUploads(Astro.csp, Astro.url);` to its frontmatter (import
   it from `src/platform/files`). Without it the browser blocks the upload. Then check each upload route still checks its own
   types and max size before `createUpload()` (`files.md`, "Your own limits"); a route that used `MAX_FILE_BYTES` as its limit
   now allows 5 GB: give it a limit of its own. And after `putFile()`, the browser code checks the complete call's answer.
   **Coming from below 0.10.23** (video). The upgrade brings `src/platform/video.ts`, `video-browser.ts`, the player
   (`src/platform/player/`) and `docs/agent/video.md` (managed), and adds `src/components/video/` (the player) and `src/portal/video/` (the upload box) when this site has none.
   They are this site's own from then on. `AGENTS.md` is left to you: copy the template's (`cp /tmp/site-template/AGENTS.md AGENTS.md`;
   this site's own rules at its end go back after it). `package.json` is left to you: add `"@videojs/react"`, `"@videojs/hlsjs-video"`, `"@videojs/youtube-video"`
   and `"@videojs/vimeo-video"`, each `"10.3.0"`, to `dependencies` (a site that had `"hls.js"` only for
   the old player may remove it), and raise
   `"astro"` to at least `"^7.4.7"` and `"hono"` to at least `"^4.13.16"` (then `npm audit fix` in step 9 finds nothing). A site
   that doesn't use video keeps the player files unused: nothing loads them. A site that already plays video its own way (files
   from `files.md`, or its own player): leave it working, and move it to `video.md` only when a task touches it or the owner asks.
   `astro.config.mjs` is left to you: add ` https://fast.wistia.net` at the end of its `frame-src` line (Wistia embeds).
   The sign-in page is left to you: add `import DemoLogin from '../../platform/DemoLogin.astro';` to the top of
   `src/pages/account/login.astro` (or this site's own sign-in page) and `<DemoLogin />` inside its card, above the first form
   (it shows only on the store's previews, `store-apps.md`). `src/env.d.ts`: add `SITE_DEMO_LOGIN?: string;` to `Env`.
   **Coming from below 0.10.24** (the owner's own payment provider). The upgrade brings `src/platform/payment-providers/` and
   `docs/agent/payments-providers.md` (managed) and `tests/payment-providers.test.ts` (with the tests in step 3). Nothing else
   changes by itself: a site that sells through the built-in payments keeps them. `.env.example` is left to you: if this
   site still has the template's, copy the provider lines from the end of `/tmp/site-template/.env.example` (names only).
   A site whose own code already calls Stripe or PayPal with the owner's keys: leave it working, and move it onto the
   helpers only when a task touches it (`payments-providers.md`, its signature checks and access rules first). An app
   for the store that sells: it must let the owner pick Ezypay, Stripe or PayPal in its admin (`store-apps.md`).
   **Coming from below 0.10.25** (the Preview and git in the editor; rules only, optional). `docs/agent/preview.md` arrives
   with the upgrade, and `docs/agent/ui.md` now holds the full "Buttons and forms" and dashboard rules. `AGENTS.md`: copy the
   template's (`cp /tmp/site-template/AGENTS.md AGENTS.md`) and add this site's own rules back at its end, if it had any.
   Nothing in the code changes.
   **Coming from below 0.10.26** (the `effect` override in step 3, and the dashboard's top-bar menus). `AGENTS.md`: copy the template's
   (`cp /tmp/site-template/AGENTS.md AGENTS.md`) and add this site's own rules back at its end, if it had any.
   `src/portal/` is this site's own code, so the upgrade leaves it. In the dashboard, clicking the user menu or the theme menu did nothing on a wide screen: the menu opened
   off screen. If this site still has the template's `Menu` (`src/portal/ui/overlay.tsx`) and top bar
   (`src/portal/routes.tsx`), take the template's: in `overlay.tsx`, `MenuItem`, `MENU_ITEMS` and the whole `Menu` (it is
   drawn in `<body>` with `createPortal`, takes a `header` and items with `checked`); in `routes.tsx`, `themeItems` and the
   account `Menu` with its `header`; in `src/styles/app.css`, `.menu-header-name`, `.menu-header-email` and
   `.menu-item .menu-item-check`. A site that changed its own menu: keep its changes, and only draw the open menu with
   `createPortal(…, document.body)`. Check it in the Preview: both menus open under their button, on a wide and a narrow screen.
   **Coming from below 0.10.27** (required: the owner's own files). Managed files only (`scripts/platform.mjs`,
   `src/platform/files.ts`, `files-browser.ts`, `video.ts`, `docs/agent/`): the upgrade brings them, and nothing in this
   site's own code changes. `AGENTS.md`: copy the template's (`cp /tmp/site-template/AGENTS.md AGENTS.md`) and add this
   site's own rules back at its end, if it had any. Check it: `npm run platform -- files search a` answers (a list, or
   "no file called").
   **Coming from below 0.10.29** (required: live meetings and webinars). The upgrade brings `src/platform/meetings.ts` and
   `docs/agent/meetings.md` (managed). Nothing else changes by itself, and nothing to install. `AGENTS.md` is left to you:
   copy the template's (`cp /tmp/site-template/AGENTS.md AGENTS.md`; this site's own rules at its end go back after it).
   A site that already runs live sessions through another service (Zoom, Meet, a video API) at the owner's request: leave it
   working; move it onto `meetings.md` only when the owner asks.
   **Coming from below 0.10.30** (the app's own email; optional). The upgrade brings `src/platform/email.ts` and
   `docs/agent/email.md` (managed), and `tests/email.test.ts` (with the tests in step 3). Nothing else changes by itself, and
   nothing to install. `AGENTS.md` is left to you: copy the template's (`cp /tmp/site-template/AGENTS.md AGENTS.md`; this
   site's own rules at its end go back after it). A site that already sends its own email through another mail service at
   the owner's request: leave it working; move it onto `email.md` only when the owner asks. A site whose code sends the
   `notification` kind through `src/platform/auth/email.ts` to reach the owner: that kind no longer exists; send to an
   address the owner saved in the app's settings instead (`email.md` "Who you may email").
   **Coming from below 0.10.31** (live updates; optional). The upgrade brings `src/platform/realtime.ts`,
   `src/platform/realtime-client.ts` and `docs/agent/realtime.md` (managed), and `tests/realtime.test.ts` (with the tests in
   step 3). `package.json` is left to you: add `"phoenix": "1.8.17"` to `dependencies` and `"@types/phoenix": "1.6.8"` to
   `devDependencies` (step 9's `npm install` fetches them). `AGENTS.md` is left to you: copy the template's
   (`cp /tmp/site-template/AGENTS.md AGENTS.md`; this site's own rules at its end go back after it). A site that already
   pushes live updates through another service at the owner's request: leave it working; move it onto `realtime.md` only
   when the owner asks.
   **Coming from below 0.10.33** (the required version: `ws` and `cross-spawn`, build tools' packages with known security
   problems, and template emails). `package.json` is left to you: the `ws` override in step 3. `package-lock.json` is left to
   you: step 3's `npm audit fix` after `npm install` moves `cross-spawn` to 7.1.2 or later (`npm ls ws cross-spawn` shows
   both). The upgrade brings `src/platform/email.ts` and `docs/agent/email.md` (managed); `tests/email.test.ts` and
   `tests/upgrade.test.ts` are left to you: copy the template's
   (`cp /tmp/site-template/tests/email.test.ts /tmp/site-template/tests/upgrade.test.ts tests/`; a site that added its own
   checks to `upgrade.test.ts` keeps them and adds the `ws` one). `AGENTS.md` is left to you: copy the template's
   (`cp /tmp/site-template/AGENTS.md AGENTS.md`; this site's own rules at its end go back after it). Nothing in this
   site's own code changes. Code that builds one html per recipient for a list can move to one template send (`email.md`
   "Each person's own values") when the task touches it.
   **Coming from below 0.10.34** (a phone app: its sign-in and its own routes). The upgrade brings `src/platform/auth/`
   (managed: `token.ts`, `token-client.ts`, `bearer.ts` and the routes that use them), `src/platform/mobile-api.ts`,
   `docs/agent/mobile-api.md` and the backend-only mode (`src/platform/backend-only*.ts`, `docs/agent/backend-only.md`,
   the middleware's first line); these are left to you. The schema line, the migration and `tests/upgrade.test.ts` are
   REQUIRED on every site, with or without a phone app: the new `src/platform/auth/` reads and writes
   `deviceIdHash` on every sign-in and refresh, so without them nobody can sign in. The rest is for a phone app. Skip what's already there:
   - `cp /tmp/site-template/tests/upgrade.test.ts tests/` (a site that added its own checks to it keeps them and adds the
     `deviceIdHash` one).
   - `prisma/schema.prisma`, model `RefreshToken`: after the `ipHash` line add
     `deviceIdHash      String?   @map("device_id_hash") @db.Char(64)`, and after `@@index([familyId])` add `@@index([deviceIdHash])`.
   - The migration: `mkdir -p prisma/migrations/20261130120000_app_device_tokens && cp /tmp/site-template/prisma/migrations/20261130120000_app_device_tokens/migration.sql prisma/migrations/20261130120000_app_device_tokens/`.
   - The phone app's routes: no `src/server/mobile/` yet → `cp -R /tmp/site-template/src/server/mobile src/server/ && cp /tmp/site-template/docs/api-contract-mobile-v1.md docs/`.
     Then in `src/server/app.ts` add `import {mobileRoutes} from './mobile';` and, after the last `.route(…)` line and before
     `.notFound`, `.route('/mobile', mobileRoutes)`. A site that already serves a phone app from its own routes keeps them
     working as they are; new app routes go in `src/server/mobile/v1/` (`mobile-api.md`).
   - `src/middleware.ts` and `astro.config.mjs`, if this site changed them: bring in the template's `backendOnly` lines.
   - The tests: `cp /tmp/site-template/tests/integration/app-token.test.ts tests/integration/ && cp /tmp/site-template/tests/workerd-token.test.ts /tmp/site-template/tests/mobile-boundary.test.ts /tmp/site-template/tests/backend-only.test.ts tests/ && mkdir -p tests/workerd tests/mobile && cp /tmp/site-template/tests/workerd/token-worker.ts tests/workerd/ && cp -n /tmp/site-template/tests/mobile/v1.test.ts tests/mobile/`.
   Nothing else changes by itself: browsers keep signing in with cookies, and the website's routes stay as they are.
   **Coming from below 0.10.35** (the admin of a backend-only app). Only `docs/agent/backend-only.md` is managed. The
   files that changed are this site's own, so the upgrade leaves them: `src/portal/routes.tsx`,
   `src/portal/screens/overview.tsx`, `src/portal/screens/account.tsx`, `src/pages/dashboard/[...path].astro`,
   `src/layouts/Base.astro`, `src/pages/500.astro` and `src/components/NotFound.astro`.
   - A project WITH `site-mode.json` (backend only): make those changes, as `backend-only.md` "The admin is about this app"
     lists them, by hand: this site may have changed those files. Compare each with the template's
     (`diff -u /tmp/site-template/<file> <file>`) and bring in every `backendOnly` part and its words. Then open the
     dashboard in the Preview: no Jobs, no "website" links.
   - Every project: in `src/portal/screens/overview.tsx`, greet nobody by the owner's placeholder name: the template's
     `firstNameOf()` and `OWNER_PLACEHOLDER_NAME`, copied in.
   - A website (no `site-mode.json`): nothing else. It looks and works as before.
9. Check it:
   ```bash
   npm install
   npx prisma generate
   npx prisma migrate deploy   # skip this line if DATABASE_URL isn't set in this editor: Publish applies migrations
   npm test
   npm run build
   ```
   `tests/upgrade.test.ts` fails with what's missing if a schema line was skipped.
10. In the Preview: open the admin with the shield in the bar, sign up as a normal user with the emailed code and check they get no admin, if this site has `/jobs/` and came from below 0.10.13, check it shows skeleton rows and then its jobs, and check the pages this site changed.
11. Commit, do the owner's task, and at the end tell them in plain words what changed, and that it goes live when they publish. Only say what changed for this site. If it has `/jobs/` and came from below 0.10.13: the jobs list now shows loading rows, and filters without reloading the page. If it came from below 0.10.15: new sign-ups confirm their email with a 6-digit code, and anyone whose email was never confirmed may need to choose a new password. If it was below 0.10.11, also:
   - Password sign-up and sign-in work now, and pages load faster.
   - After publishing, they open the admin once with **View as admin** in the dashboard. It's the only way in from now on.
   - Whoever was an owner in the site before is now a normal user, and admins stay. Team members get in by signing up on the app; the owner gives them a role under Users.

## From a website
`template.json` says `"template": "astro-static"`: the owner turned this website into an app. `npm run platform -- upgrade` can't do
this (it only upgrades within one template). The website's pages, posts, words, images and look are the owner's and must all come
through; the app template's own sample pages must not appear. Nothing reaches visitors until they publish.
1. Commit what's there (never stash). Keep a copy of the website and unzip this template, as in "Steps" step 1:
   ```bash
   rm -rf /tmp/site-website /tmp/site-template && mkdir /tmp/site-website /tmp/site-template
   git archive HEAD | tar -x -C /tmp/site-website
   unzip -q {{TEMPLATE_ZIP}} -d /tmp/site-template
   ```
2. Put the template in place of the website's files, then bring the website back over it from `/tmp/site-website`:
   ```bash
   find . -mindepth 1 -maxdepth 1 ! -name .git ! -name .platform ! -name node_modules -exec rm -rf {} +
   cp -a /tmp/site-template/. .
   ```
   - `src/content/` (`site.ts`, the blog), `src/assets/`, `public/`, `src/styles/`: the website's, copied over the template's. Keep
     the template's own lines in `src/styles/global.css` that its account and dashboard pages use; the website's look wins elsewhere.
   - `src/pages/`: the website's pages replace the template's of the same path (`index.astro`, `about.astro`, `contact.astro`,
     `blog/`). Each one gets `export const prerender = true;` in its front matter (this template renders on the server unless a
     page says so). Delete the template's sample pages the website didn't have (`jobs/` and any other); keep its app pages
     (`account/`, `dashboard/`, `portal/`, `site-api/`, `checkout/`, `thanks/`, `404.astro`, `500.astro`, `robots.txt.ts`,
     `sitemap.xml.ts`, `rss.xml.ts`).
   - `src/components/` and `src/layouts/`: the website's own components come over; where a file has the same name, keep the
     website's look and the template's code (the account links and scripts in `Base.astro`, `App.astro` as it is).
   - `src/lib/`: add the website's own files the template doesn't have. `package.json`: add any package the website added that
     this template doesn't list; keep the template's versions for the rest.
   - Never copy back the website's `template.json`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `CHANGELOG.md`, `docs/agent/`,
     `scripts/`, `astro.config.mjs` or `package-lock.json`: they are this template's now.
3. `npm install`, `npm run platform -- check --from /tmp/site-template` (no difference), `npm run build`, `npm test`. Open the
   Preview: every page the website had still shows, with its words and look, at the same address.
4. Commit. Then tell the owner in one plain line that the site is now set up as an app, and do their task.
If it can't finish: `git reset --hard HEAD && git clean -fd` puts the website back exactly as it was. Do the owner's task only if
it needs no app feature; otherwise tell them in plain words it didn't finish and that support can help. Never publish a half-moved site.

## On a developer's own computer
If `git remote -v` lists `upstream` (the template repository it was cloned from), an upgrade is a merge, not step 1: commit
everything, `git fetch upstream --tags`, then `git merge "$(git describe --tags --abbrev=0 upstream/main)"` (the newest release, at
least the required version). Solve conflicts (`package-lock.json`: `git checkout --theirs package-lock.json`, then `npm install`; the
template's managed files and `AGENTS.md`: take the template's), then follow these steps from step 2 and check it. A copy with no
shared history merges once with `--allow-unrelated-histories`. No `upstream` and no editor: add the template's repository as
`upstream` (`DEVELOPERS.md` names it) and merge; there is no copy to download.

## What each version fixed
A site below a version has its problems, and these rules can't fix them for it:
- below 0.10.35: a backend-only app's admin shows a Jobs screen and "website" links that answer 404 (`backend-only.md`);
- below 0.10.34: a phone app can't sign in to it (no tokens) and has no routes of its own (`/site-api/mobile/v1`: `mobile-api.md`);
- below 0.10.33: it ships packages with known security problems (`ws` and `cross-spawn`, through the build tools), and no
  template emails (one email with each person's own values, filled in and escaped by the platform) and no `previewEmail`;
- below 0.10.32: no `realtime` check (it can't see whether live updates connect, or send a test event);
- below 0.10.31: no helper for live updates (events pushed to the page, chat, who's online, through the platform);
- below 0.10.30: no helper for the app's own email (receipts, reminders, newsletters through the platform, from the owner's domain);
- below 0.10.29: no helper for the platform's live meetings and webinars (scheduling, going live, who may join, keeping a recording);
- below 0.10.27: it can't find the files and videos the owner uploaded in the dashboard (`files search`);
- below 0.10.26: it ships a package with a known security problem (`effect`, through `prisma`);
- below 0.10.24: no safe helpers for the owner's own Ezypay, Stripe or PayPal account (an app that sells can't let the owner pick);
- below 0.10.23: it can't upload or play the platform's video;
- below 0.10.22: file uploads can fail on a custom domain and are limited to 100 MB;
- below 0.10.21: a list bound as one raw-SQL parameter (`unnest(${ids}::text[])`, `= ANY(${ids})`) fails on the live database with
  `malformed array literal` although every local test passes;
- below 0.10.20: `npm run platform -- check` puts a half-done merge back with the wrong file, and on a developer's computer its AI can
  open a placeholder as a link;
- below 0.10.19: it can't tell when the template's own files were changed, and a Windows copy can change their line endings;
- below 0.10.18: its sample data doesn't stop on a database in use, and it can't be signed in to on a developer's own computer;
- below 0.10.17: it ships packages with known security problems (`undici`);
- below 0.10.16: someone could take over an account by signing up with its address first, and limits on sign-in can be got around;
- below 0.10.11: someone could also take over its admin, password sign-up and sign-in don't work once deployed, and every database
  query is slow.

## If it can't finish
Stop before committing, restore with `git checkout .` and `git clean -fd` on what the upgrade added, do the owner's task, and tell them it didn't finish. The site keeps
working as it did. Then write the required version to `.platform/upgrade-failed` (git-ignored, so it survives the restore), so the next session doesn't spend the owner's AI plan on the same failure. A newer required version, or the owner asking, tries again. Never publish a half-done upgrade.
