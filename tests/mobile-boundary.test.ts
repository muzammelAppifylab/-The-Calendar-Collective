import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {dirname, join, relative} from 'node:path/posix';
import {fileURLToPath} from 'node:url';

import {describe, expect, it} from 'vitest';

import {appClientOf, compareAppVersions, mobileVersion, mobileVersions} from '../src/platform/mobile-api';

/**
 * The phone app's routes stay its own (docs/agent/mobile-api.md): the website never imports from
 * `src/server/mobile/`, every version has its contract, and the one mount line is in `app.ts`. The
 * other way, the mobile code imports only what can't change the website: the platform's helpers
 * (`src/platform/`, never the website's own route apps), `src/lib/`, the website's services
 * (`src/server/services/`) and the Prisma client. Never `src/server/app.ts`, `src/server/routes/`,
 * `src/middleware.ts` or anything else that mounts or patches the website's routes: importing one
 * would let mobile code change every web route at load (`app.use('*', …)`) without touching a web file.
 * The website's editor runs this with `npm test` after every change (the mobile check).
 */
const root = fileURLToPath(new URL('..', import.meta.url));
const MOBILE = join(root, 'src/server/mobile');

/** Where mobile code may import from (relative imports, resolved), besides its own folder. */
const MOBILE_MAY_IMPORT = ['src/platform', 'src/lib', 'src/server/services', 'src/generated/prisma', 'src/generated/prisma-node'];
/** Inside `src/platform/`: the modules that ARE route apps the website mounts (sign-in, admin, owner…). */
const PLATFORM_ROUTE_APPS = /^src\/platform\/auth\/(?:routes|admin|owner|security-routes|code-routes|sign-up|token)(?:\.ts)?$/;
/** Imported names that are the website's route apps (`app`, `authRoutes`, `siteRoutes`…): never in mobile code. */
const ROUTE_APP_NAME = /^(?:app|backend|\w+Routes)$/;

const specifiersOf = (text: string) =>
  [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)].map(match => match[1]!);

/** The names a file imports from each relative module: `import {a, b as c} from './x'` → a, b. */
const namedImportsOf = (text: string) =>
  [...text.matchAll(/\bimport\s+(?:type\s+)?(?:\w+\s*,\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)].map(match => ({
    spec: match[2]!,
    names: match[1]!
      .split(',')
      .map(part => part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!.trim())
      .filter(Boolean),
  }));

/** Why this mobile file's imports are refused (empty when they are all allowed). */
function mobileImportProblems(file: string, text: string): string[] {
  const problems: string[] = [];
  for (const spec of specifiersOf(text)) {
    if (!spec.startsWith('.')) continue; // a package (hono, zod…)
    const target = relative(root, join(dirname(file), spec)).replace(/\\/g, '/');
    const inside = (dir: string) => target === dir || target.startsWith(`${dir}/`);
    if (inside('src/server/mobile')) continue;
    if (!MOBILE_MAY_IMPORT.some(inside)) problems.push(`${spec} (${target}: not an allowed import for mobile code)`);
    else if (PLATFORM_ROUTE_APPS.test(target)) problems.push(`${spec} (${target}: a route app the website mounts)`);
  }
  for (const {spec, names} of namedImportsOf(text)) {
    if (!spec.startsWith('.')) continue;
    const target = relative(root, join(dirname(file), spec)).replace(/\\/g, '/');
    if (target === 'src/server/mobile' || target.startsWith('src/server/mobile/')) continue;
    for (const name of names) if (ROUTE_APP_NAME.test(name)) problems.push(`${name} from ${spec} (the website's routes)`);
  }
  return problems;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'generated' || name.startsWith('.')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx|astro|js|mjs)$/.test(name)) out.push(path);
  }
  return out;
}

describe('the phone app API boundary', () => {
  it('no website code imports from src/server/mobile/ (only app.ts mounts it)', () => {
    const specifiers = (text: string) =>
      [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)].map(match => match[1]!);
    const importsMobile = (file: string) =>
      specifiers(readFileSync(file, 'utf8')).some(spec => {
        if (!spec.startsWith('.')) return false;
        const target = join(dirname(file), spec);
        return target === MOBILE || target.startsWith(`${MOBILE}/`);
      });
    const offenders = sourceFiles(join(root, 'src'))
      .filter(file => !file.startsWith(`${MOBILE}/`))
      .filter(file => relative(root, file) !== 'src/server/app.ts')
      .filter(importsMobile)
      .map(file => relative(root, file));
    expect(offenders).toEqual([]);
  });

  it("mobile code imports only the platform, src/lib, the website's services and the Prisma client", () => {
    const offenders = sourceFiles(MOBILE)
      .map(file => ({file: relative(root, file), problems: mobileImportProblems(file, readFileSync(file, 'utf8'))}))
      .filter(entry => entry.problems.length);
    expect(offenders).toEqual([]);
  });

  it('the import check refuses what can change the website, and allows the rest', () => {
    const at = join(MOBILE, 'v1/feature.ts');
    const refused = [
      "import {app} from '../../app';",
      "import {jobRoutes} from '../../routes/jobs';",
      "import {onRequest} from '../../../middleware';",
      "const m = await import('../../../middleware.ts');",
      "import {authRoutes} from '../../../platform/auth';",
      "import {tokenRoutes} from '../../../platform/auth/token';",
      "import {pageContext} from '../../page';",
      "import Home from '../../../pages/index.astro';",
    ];
    for (const line of refused) expect(mobileImportProblems(at, line), line).not.toEqual([]);
    const allowed = [
      "import {Hono} from 'hono';",
      "import {requireAuth, withViewer} from '../../../platform/guards';",
      "import {getDb} from '../../../platform/db';",
      "import {formatMoney} from '../../../lib/format';",
      "import {listJobs} from '../../services/jobs';",
      "import type {Job} from '../../../generated/prisma/client';",
      "import {jobs} from './jobs';",
      "import {mobileVersion} from '../../../platform/mobile-api';",
    ];
    for (const line of allowed) expect(mobileImportProblems(at, line), line).toEqual([]);
  });

  it('app.ts mounts every version once, at /site-api/mobile', () => {
    expect(readFileSync(join(root, 'src/server/app.ts'), 'utf8')).toContain(".route('/mobile', mobileRoutes)");
  });

  it('every version folder has its contract, and is mounted', () => {
    const versions = readdirSync(MOBILE).filter(name => /^v[1-9][0-9]*$/.test(name));
    expect(versions.length).toBeGreaterThan(0);
    const index = readFileSync(join(MOBILE, 'index.ts'), 'utf8');
    for (const version of versions) {
      expect(existsSync(join(root, `docs/api-contract-mobile-${version}.md`)), `docs/api-contract-mobile-${version}.md`).toBe(true);
      expect(index, `${version} in mobileVersions({…})`).toMatch(new RegExp(`\\b${version}\\b`));
    }
  });

  it('the helper: versions are v1, v2…; app versions compare by number', async () => {
    expect(() => mobileVersion('1')).toThrow();
    expect(() => mobileVersions({latest: mobileVersion('v1')})).toThrow();
    expect(compareAppVersions('1.10.0', '1.9.9')).toBe(1);
    expect(compareAppVersions('1.4.0+12', '1.4.0+3')).toBe(1);
    expect(compareAppVersions('1.4', '1.4.0')).toBe(0);
    const client = appClientOf(new Request('https://x.test/', {headers: {'x-app-version': '1.4.2+7'}}), 'v1');
    expect(client.atLeast('1.4.0')).toBe(true);
    expect(client.atLeast('1.5.0')).toBe(false);
    expect(appClientOf(new Request('https://x.test/'), 'v1').atLeast('0.0.1')).toBe(false);
  });
});
