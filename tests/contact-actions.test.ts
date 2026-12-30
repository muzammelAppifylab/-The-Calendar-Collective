import {describe, expect, it} from 'vitest';

import {describeContactAction, parseContactAction, whyNothing} from '../src/lib/contact-actions';

const lists = [{id: 1, name: 'VIP'}];
const stages = [{id: 4, name: 'New'}];

describe('automations that change a contact, in words', () => {
  it('say why they do nothing', () => {
    const on = {lists, deals: {on: true, stages}};
    expect(whyNothing({kind: 'list_add', listId: 1}, on)).toBeNull();
    expect(whyNothing({kind: 'list_remove', listId: 2}, on)).toBe('the list is gone');
    expect(whyNothing({kind: 'deal', stageId: 4}, on)).toBeNull();
    expect(whyNothing({kind: 'deal', stageId: 5}, on)).toBe('the stage is gone');
    expect(whyNothing({kind: 'deal', stageId: 4}, {lists, deals: {on: false, stages: []}})).toBe('deals are off');
    // Not known to this viewer: nothing is claimed.
    expect(whyNothing({kind: 'list_add', listId: 9}, undefined)).toBeNull();
  });

  it('a reminder by email too', () => {
    expect(parseContactAction({kind: 'reminder', days: 1, text: 'Call', byEmail: false})).toEqual({action: {kind: 'reminder', days: 1, text: 'Call'}});
    expect(parseContactAction({kind: 'reminder', days: 1, text: 'Call', byEmail: 'yes'})).toEqual({fields: {byEmail: 'Choose on or off.'}});
    const parsed = parseContactAction({kind: 'reminder', days: 1, text: 'Call', byEmail: true});
    expect('action' in parsed && describeContactAction(parsed.action, {lists, stages})).toBe('Remind the host 1 day later, by email too: Call');
  });
});
