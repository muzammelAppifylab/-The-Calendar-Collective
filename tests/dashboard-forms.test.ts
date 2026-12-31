import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {expect, it} from 'vitest';

import {ACTIVITY_KINDS, type ActivityRow} from '../src/lib/activity';
import {describe as inWords} from '../src/portal/activity-words';
import {coverResult} from '../src/portal/screens/availability';
import {roleId} from '../src/portal/screens/roles';

it('time off says what clients will see before it is saved', () => {
  const kim = {id: 2, name: 'Kim'};
  const of = (same: string[], page: boolean, services = ['Intro', 'Review']) => coverResult({services, items: [{...kim, same, page}]}, 2);
  expect(of(['Intro', 'Review'], false)).toMatchObject({tone: 'info', title: 'Clients see: Book with Kim'});
  expect(of([], true)?.text).toBe('“Intro”, “Review”: the link opens Kim’s page.');
  expect(of(['Intro'], false)).toMatchObject({tone: 'warning', title: 'Clients see “Book with Kim” on “Intro” only'});
  expect(of([], false)).toMatchObject({tone: 'warning', title: 'Clients will see no link'});
  expect(of([], true, [])).toMatchObject({tone: 'warning', title: 'Clients will see no link'});
  expect(coverResult({services: [], items: []}, 2)).toBeNull();
});

it('a role’s Id comes from its name, and no two are the same', () => {
  expect(roleId('Front desk', [])).toBe('front-desk');
  expect(roleId('Équipe d’accueil', ['equipe-d-accueil'])).toBe('equipe-d-accueil-2');
  expect(roleId('24/7 help', [])).toBe('role-24-7-help');
  expect(roleId('فريق', ['role'])).toBe('role-2');
});

it('everything the app writes down has its words and its kind in the activity log', () => {
  const files = (dir: string): string[] => readdirSync(dir, {withFileTypes: true}).flatMap(f => (f.isDirectory() ? files(join(dir, f.name)) : f.name.endsWith('.ts') ? [join(dir, f.name)] : []));
  const written = new Set<string>();
  for (const file of files('src/server'))
    for (const [, call] of readFileSync(file, 'utf8').matchAll(/\baudit(?:Tx)?\(([\s\S]{0,400}?)target/g))
      for (const [, action] of (/action:([^,]*)/.exec(call!)?.[1] ?? '').matchAll(/'([a-z]+(?:_[a-z]+)+)'/g)) written.add(action!);
  expect(written.size).toBeGreaterThan(90);
  const words = readFileSync('src/portal/activity-words.ts', 'utf8');
  const kinds = new Set<string>(Object.values(ACTIVITY_KINDS).flat());
  expect([...written].filter(a => !new RegExp(`\\b${a}\\b`).test(words))).toEqual([]);
  expect([...written].filter(a => !kinds.has(a))).toEqual([]);
});

it('the activity log says names, and what kind of thing it was when there is none', () => {
  const line = (over: Partial<ActivityRow>) => {
    const {what, detail} = inWords({id: '1', actor: {id: 1, name: 'Sam'}, action: 'poll_changed', target: 'meeting_poll:3', meta: null, createdAt: '2027-01-01T00:00:00Z', ...over});
    return [what, detail];
  };
  expect(line({targetName: 'Team lunch'})).toEqual(['changed poll “Team lunch”', undefined]);
  expect(line({})).toEqual(['changed a poll', undefined]);
  const moved = {action: 'booking_moved', target: 'booking:18'};
  expect(line({...moved, targetName: 'Maria Lopez', targetNote: 'Haircut'})).toEqual(['moved Maria Lopez’s booking to another time', 'Haircut']);
  expect(line(moved)).toEqual(['moved a booking to another time', undefined]);
  expect(line({action: 'webhook_tested', target: 'webhook:2', targetName: 'hooks.example.com', meta: {ok: true}})).toEqual(['sent a test to webhook “hooks.example.com”', 'Delivered']);
  expect(line({action: 'appointment_deleted', target: 'appointment:9', meta: {name: 'Haircut'}})).toEqual(['deleted appointment “Haircut”', undefined]);
  expect(line({action: 'automation_deleted', target: 'automation:32', meta: {name: 'Reminder: …'}})).toEqual(['deleted booking email “Reminder: …”', undefined]);
  expect(line({action: 'automation_deleted', target: 'automation:40', meta: {action: 'list_add'}})).toEqual(['deleted the contact automation “Add them to a list”', undefined]);
  expect(line({action: 'deal_deleted', target: 'deal:1'})).toEqual(['deleted a deal', undefined]);
  expect(line({action: 'api_key_used', target: 'api_key:1', meta: {key: 'Zapier', did: 'move'}})).toEqual(['moved a booking with API key “Zapier”', undefined]);
});
