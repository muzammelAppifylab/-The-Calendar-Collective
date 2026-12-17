import {mobileVersions} from '../../platform/mobile-api';
import {v1} from './v1';

/**
 * The phone app's own API, one folder per version (docs/agent/mobile-api.md):
 *
 *   /site-api/mobile/v1/*   ./v1/   contract: docs/api-contract-mobile-v1.md
 *
 * A breaking change (a field removed, renamed or changing meaning or type) is a NEW version: copy
 * `v1/` to `v2/`, change `v2/`, add `v2` below and `docs/api-contract-mobile-v2.md`. Keep every
 * version here until the owner retires it: older app builds in people's phones still call it.
 *
 * Mobile code imports only `src/platform/` helpers, `src/lib/`, `src/server/services/` and the Prisma
 * client, never the website's routes (`src/server/app.ts`, `src/server/routes/`, `src/middleware.ts`);
 * the website's code never imports from this folder (tests/mobile-boundary.test.ts).
 */
export const mobileRoutes = mobileVersions({v1});
