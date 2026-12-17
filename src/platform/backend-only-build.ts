import {existsSync, readFileSync, rmSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

import type {AstroIntegration} from 'astro';

import {servedInBackendMode} from './backend-only-paths';

/**
 * Backend-only mode at build (`backend-only.ts`): reads `site-mode.json` at the project's root. With
 * `{"mode": "backend"}` it
 *   1. sets `import.meta.env.SITE_BACKEND_ONLY = '1'` for the app (the middleware answers every public
 *      path with a 404), in `npm run build` and in the dev server alike;
 *   2. after a build, deletes every prerendered page outside the served paths (`backend-only-paths.ts`),
 *      so no public page is uploaded and served as a file.
 * No file, or any other mode: the project builds as a website and app, exactly as before.
 * Registered once in `astro.config.mjs` (`integrations: [backendOnly(), …]`).
 */
export const SITE_MODE_FILE = 'site-mode.json';

/** Is the project at `root` backend only? A missing or unreadable file means no. */
export function isBackendOnly(root: string): boolean {
  const file = join(root, SITE_MODE_FILE);
  if (!existsSync(file)) return false;
  try {
    return (JSON.parse(readFileSync(file, 'utf8')) as {mode?: unknown})?.mode === 'backend';
  } catch {
    return false;
  }
}

/** The files a prerendered page may have been written to: `<page>/index.html`, `<page>.html`, an endpoint's own name. */
function pageFiles(dir: string, pathname: string): string[] {
  const clean = pathname.replace(/^\/+/, '').replace(/\/+$/, '');
  return [join(dir, clean, 'index.html'), `${join(dir, clean)}.html`, join(dir, clean)];
}

export function backendOnly(): AstroIntegration {
  let on = false;
  return {
    name: 'backend-only',
    hooks: {
      'astro:config:setup': ({config, updateConfig}) => {
        on = isBackendOnly(fileURLToPath(config.root));
        updateConfig({
          vite: {define: {'import.meta.env.SITE_BACKEND_ONLY': JSON.stringify(on ? '1' : '')}},
        });
      },
      'astro:build:done': ({dir, pages, logger}) => {
        if (!on) return;
        const out = fileURLToPath(dir);
        let removed = 0;
        for (const {pathname} of pages) {
          if (servedInBackendMode(`/${pathname.replace(/^\/+/, '')}`)) continue;
          for (const file of pageFiles(out, pathname)) {
            if (existsSync(file) && statSync(file).isFile()) {
              rmSync(file);
              removed++;
            }
          }
        }
        logger.info(`backend only: ${removed} public page file(s) left out of the build`);
      },
    },
  };
}
