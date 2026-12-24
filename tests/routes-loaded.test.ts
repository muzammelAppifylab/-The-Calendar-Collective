import {readdirSync} from 'node:fs';
import {expect, it, vi} from 'vitest';

/**
 * Files of the server read each other in circles, and what one of them needs while it LOADS may not be there yet. A route
 * whose validator is missing then answers 404 instead of failing: so, starting from every file, each route has all of its steps.
 */
it('every route is whole, whichever file is loaded first', async () => {
  const files = (readdirSync('src/server', {recursive: true}) as string[]).filter(f => f.endsWith('.ts') && !f.endsWith('.d.ts'));
  expect(files.length).toBeGreaterThan(50);
  const holes: Record<string, string[]> = {};
  for (const file of files) {
    vi.resetModules();
    await import(`../src/server/${file}`);
    const {app} = await import('../src/server/app');
    const missing = app.routes.filter(r => typeof r.handler !== 'function').map(r => `${r.method} ${r.path}`);
    if (missing.length) holes[file] = missing;
  }
  expect(holes).toEqual({});
}, 120_000);
