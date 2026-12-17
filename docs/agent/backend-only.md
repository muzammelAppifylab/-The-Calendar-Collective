# Backend only: no web front end

A `site-mode.json` at the top of the project with `{"mode": "backend"}` means this project is the backend
of a phone app. **There is no website, and the phone app is the client.** The platform set the file when
it made the project; nothing else turns the mode on or off.

## What is served
Only these paths answer (`src/platform/backend-only-paths.ts`):

| Path | What |
| --- | --- |
| `/site-api/*` | this app's API: the phone app calls `/site-api/mobile/v1/*` (`src/server/mobile/`) and the sign-in |
| `/api/*`, `/__platform/*` | the platform's own paths on this address |
| `/dashboard/*` (and `/portal/*`) | the admin |
| `/account/*` | the sign-in pages the admin needs |
| `/_astro/*` | the scripts and styles those pages load |

Every other path answers a plain 404 (`src/middleware.ts`), and the build deletes every other prerendered
page from its output (`src/platform/backend-only-build.ts`), so the home page, the blog, the jobs pages,
the sitemap and the feed are never served.

## How to build features
- Build what the phone app needs as its own versioned routes in `src/server/mobile/v1/` (`/site-api/mobile/v1/*`),
  the same layout as an app on a website (`mobile-api.md`: the folder, versions, `docs/api-contract-mobile-v1.md`),
  with the same guards, validation, database and performance rules as any route (`site-api.md`, `security.md`,
  `performance.md`). Shared code the routes use (services, helpers) can live in `src/server/` or `src/lib/`: here
  the app's editor owns the whole project.
- People sign in with the platform's sign-in (`auth.md`); the admin's screens go in `/dashboard`
  (`ui.md`).
- Never add a public page, a blog post, a sitemap entry or SEO work: nobody can open them.
- Never delete or change `site-mode.json`, and never add it to a project that doesn't have it.
- Check your work as for any site: `npm run build` and `npm test`.

## The admin is about this app
The admin (`/dashboard`) is for whoever runs the phone app: its users, roles, activity and the app's own
records. With `backendOnly` (from `src/platform/backend-only.ts`) the template's admin already leaves out
what only a website has: the Jobs screen and its overview tile, setup step and "Post a job" button, and
every "View the website" or "Back to the website" link (the sidebar, the account menu, the sign-in prompt,
the sign-in pages' menu and footer, the error and not-found pages). Keep it that way:
- Never link the admin to `/`, `/blog/`, `/jobs/` or any other public page: each answers 404.
- When the owner asks to see or manage the app's data (its people's records, what they log, totals), add
  it as admin screens (`ui.md` "A new screen, start to finish"), and swap the overview's tiles for the
  numbers the app is about. Only what an admin needs: a person's own data stays theirs (`security.md`).
- An older project still shows them: its `src/portal/` predates this. When a task touches the admin, take
  them out in the same task, in this project's own code: in `src/portal/routes.tsx` leave the jobs item out
  of `NAV_GROUPS`, `jobsRoute` out of `routeTree` and the overview loader's jobs read, and drop the
  "Back to the website" sidebar link and menu item; in `src/portal/screens/overview.tsx` drop the jobs
  tile, step and button and "View the website"; in `src/pages/dashboard/[...path].astro` drop "Back to the
  website"; in `src/layouts/Base.astro` render no `NAV`, footer "Explore" column, RSS or sitemap link, and
  point the brand at `/dashboard`; in `src/pages/500.astro` and `src/components/NotFound.astro` send "Back to
  home" to `/dashboard` ("Back to the dashboard"); in `src/portal/screens/account.tsx` send a deleted account to
  `/account/login/`, not `/`. In `overview.tsx` the words follow too: "your app" for "your site" when the site
  has no name, and "So it never depends on one person." Gate each on `backendOnly`, or delete it outright in a
  project that has `site-mode.json`. Leave the jobs code and its table alone (the database keeps them); just never
  show them.

## An older project
A project without `src/platform/backend-only.ts` has no backend-only mode: keep it a normal site, and
never copy the mode into it by hand.
