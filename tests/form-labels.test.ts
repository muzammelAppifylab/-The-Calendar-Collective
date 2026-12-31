import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

import {describe, expect, it} from 'vitest';

/** `form.field('email')` names its control `f-email`: a `<Field>` with another id has a label and an error that belong to nothing. */
const files = (dir: string): string[] => readdirSync(dir, {withFileTypes: true}).flatMap(e => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.tsx') ? [join(dir, e.name)] : []));

describe('labels in the dashboard', () => {
  it('every Field has the id of the control inside it', () => {
    let seen = 0;
    const wrong = files('src/portal').flatMap(file => {
      const source = readFileSync(file, 'utf8');
      return [...source.matchAll(/<Field\b[^<]*?\bid="([^"]+)"/g)].flatMap(m => {
        const inside = source.slice(m.index, source.indexOf('</Field>', m.index));
        const name = /\{\.\.\.[\w.]+\.field\('([^']+)'\)\}/.exec(inside)?.[1];
        if (!name) return [];
        seen++;
        // A control may be given an id of its own after the spread.
        const own = inside.slice(m[0].length).includes(`id="${m[1]}"`);
        return own || m[1] === `f-${name}` ? [] : [`${file}: "${m[1]}" holds f-${name}`];
      });
    });
    expect(wrong).toEqual([]);
    expect(seen).toBeGreaterThan(50);
  });
});
