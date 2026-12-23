import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {describe, expect, it} from 'vitest';

import {isBackendOnly} from '../src/platform/backend-only-build';
import {servedInBackendMode} from '../src/platform/backend-only-paths';

describe('backend-only mode', () => {
  it('serves only the API, the platform paths, the admin and its sign-in pages', () => {
    for (const path of [
      '/site-api/items',
      '/api/public/brand',
      '/__platform/files/abc',
      '/dashboard',
      '/dashboard/users',
      '/portal/',
      '/account/login/',
      '/_astro/app.js',
    ]) {
      expect(servedInBackendMode(path), path).toBe(true);
    }
    for (const path of ['/', '/about/', '/blog/', '/jobs/x/', '/sitemap.xml', '/rss.xml', '/dashboards', '/site-api']) {
      expect(servedInBackendMode(path), path).toBe(false);
    }
  });

  it('is on only with site-mode.json {"mode": "backend"}', () => {
    const root = mkdtempSync(join(tmpdir(), 'backend-only-'));
    try {
      expect(isBackendOnly(root)).toBe(false);
      writeFileSync(join(root, 'site-mode.json'), '{"mode": "website"}');
      expect(isBackendOnly(root)).toBe(false);
      writeFileSync(join(root, 'site-mode.json'), 'not json');
      expect(isBackendOnly(root)).toBe(false);
      writeFileSync(join(root, 'site-mode.json'), '{"mode": "backend"}');
      expect(isBackendOnly(root)).toBe(true);
    } finally {
      rmSync(root, {recursive: true, force: true});
    }
  });
});
