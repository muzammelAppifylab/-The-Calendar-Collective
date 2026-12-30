import {describe, expect, it} from 'vitest';

import {CODE_LENGTH, CODE_LETTERS, codeText, eventWhen, mostTickets, movedAlong, readCode, roomOpensAt, seatsLeft, signUpState, zoneText} from '../src/lib/events';
import {parseEvent} from '../src/server/event-store';
import {newCode} from '../src/server/events';

/** Events (K16), the parts without a database: when sign-up is open, seats, codes, the form. */
const HOUR = 3_600_000;
const now = Date.parse('2026-11-02T10:00:00Z');
const at = (hours: number) => new Date(now + hours * HOUR);

describe('sign-up', () => {
  const event = {status: 'LIVE', startsAt: at(5), endsAt: at(7), opensAt: null, closesAt: null};
  it('is open until the start, or until it is closed; a day it opens comes first', () => {
    expect(signUpState(event, now)).toBe('open');
    expect(signUpState({...event, opensAt: at(1)}, now)).toBe('soon');
    expect(signUpState({...event, closesAt: at(-1)}, now)).toBe('closed');
    expect(signUpState({...event, startsAt: at(-1)}, now)).toBe('closed');
    // Somebody may still come in while it runs, where the owner says so.
    expect(signUpState({...event, startsAt: at(-1), closesAt: at(6)}, now)).toBe('open');
    expect(signUpState({...event, startsAt: at(-3), endsAt: at(-1)}, now)).toBe('over');
    expect(signUpState({...event, status: 'CANCELLED'}, now)).toBe('cancelled');
  });
  it('the smaller of what the event and the ticket have left counts', () => {
    expect(seatsLeft({seats: null, taken: 9}, {seats: null, taken: 9})).toBeNull();
    expect(seatsLeft({seats: 10, taken: 9}, {seats: null, taken: 3})).toBe(1);
    expect(seatsLeft({seats: 10, taken: 2}, {seats: 3, taken: 2})).toBe(1);
    expect(seatsLeft({seats: 10, taken: 12}, {seats: 30, taken: 2})).toBe(0);
  });
});

describe('the site’s room', () => {
  it('counts what can be sold: all seats together, or each ticket’s own', () => {
    expect(mostTickets({seats: null, kinds: [{seats: 10}, {seats: null}]})).toBeNull();
    expect(mostTickets({seats: null, kinds: [{seats: 10}, {seats: 0}]})).toBe(10);
    expect(mostTickets({seats: 40, kinds: [{seats: 10}, {seats: null}]})).toBe(40);
    expect(mostTickets({seats: 40, kinds: [{seats: 10}, {seats: 5}]})).toBe(15);
  });
  it('opens an hour early, or later when the event is long', () => {
    expect(roomOpensAt({startsAt: at(5), endsAt: at(7)})).toBe(at(4).getTime());
    expect(roomOpensAt({startsAt: at(5), endsAt: at(9)})).toBe(at(4).getTime());
    expect(roomOpensAt({startsAt: at(5), endsAt: at(9.5)})).toBe(at(4.5).getTime());
    expect(roomOpensAt({startsAt: at(5), endsAt: at(10)})).toBe(at(5).getTime());
  });
});

describe('the code of a ticket', () => {
  it('is read however it was typed, or out of the link the QR code holds', () => {
    const code = newCode();
    expect(code).toHaveLength(CODE_LENGTH);
    expect([...code].every(ch => CODE_LETTERS.includes(ch))).toBe(true);
    expect(readCode(codeText(code))).toBe(code);
    expect(readCode(` ${codeText(code).toLowerCase()} `)).toBe(code);
    expect(readCode(`https://shop.example/dashboard/appointments?tab=events&event=1&code=${code}`)).toBe(code);
    for (const wrong of ['', 'ABCD-EFG', 'ABCD-EFG0', 'ABCD-EFGHJ', null, 12, 'x'.repeat(600)]) expect(readCode(wrong)).toBeNull();
    expect(new Set(Array.from({length: 200}, newCode)).size).toBe(200);
  });
});

describe('when it is', () => {
  it('reads on the event’s own clock, with both days when it ends on another one', () => {
    expect(eventWhen('2026-07-02T09:00:00Z', '2026-07-02T11:30:00Z', 'Europe/London')).toBe('Thursday 2 July 2026, 10:00 AM to 12:30 PM');
    expect(eventWhen('2026-07-02T21:00:00Z', '2026-07-03T01:00:00Z', 'Europe/London')).toBe('Thursday 2 July 2026, 10:00 PM to Friday 3 July 2026, 2:00 AM');
    expect(zoneText('America/New_York')).toBe('New York time');
  });
});

describe('the form', () => {
  const form = {
    title: ' Autumn  talk ', description: 'Hello', startsAt: '2027-07-01T18:00', endsAt: '2027-07-01T20:00', timezone: 'Europe/London', place: {kind: 'ADDRESS', value: '1 High Street'},
    opensAt: null, closesAt: null, seats: 40, live: true, agenda: [{at: '2027-07-01T19:00', title: 'Talk', speaker: 'Ana'}, {at: '2027-07-01T18:00', title: 'Doors', speaker: ''}],
    kinds: [{id: null, name: 'Seat', priceKey: null, seats: null, perPerson: 2}],
  };
  const check = (over: Record<string, unknown>) => Object.keys(parseEvent({...form, ...over}, now).fields);

  it('takes times on the clock of its time zone and puts the programme in order', () => {
    const {event, fields} = parseEvent(form, now);
    expect(fields).toEqual({});
    expect(event).toMatchObject({title: 'Autumn talk', startsAt: new Date('2027-07-01T17:00:00Z'), endsAt: new Date('2027-07-01T19:00:00Z'), kinds: [{name: 'Seat', perPerson: 2}]});
    expect(event.agenda.map(a => a.title)).toEqual(['Doors', 'Talk']);
    expect('bannerFileId' in event).toBe(false);
  });
  it('says what is wrong, field by field', () => {
    expect(check({title: ''})).toEqual(['title']);
    expect(check({title: 'x'.repeat(121)})).toEqual(['title']);
    expect(check({endsAt: '2027-07-01T18:00'})).toContain('endsAt');
    expect(check({startsAt: '2027-02-30T10:00'})).toContain('startsAt');
    expect(check({startsAt: '2030-07-01T18:00', endsAt: '2030-07-01T20:00', agenda: []})).toEqual(['startsAt']);
    expect(check({timezone: 'Mars/Base'})).toContain('timezone');
    expect(check({place: {kind: 'ADDRESS', value: ''}})).toEqual(['place']);
    expect(check({place: {kind: 'LINK', value: 'http://example.test/x'}})).toEqual(['place']);
    expect(check({place: {kind: 'LINK', value: 'javascript:alert(1)'}})).toEqual(['place']);
    expect(check({place: {kind: 'ROOM', value: ''}, endsAt: '2027-07-01T23:30'})).toEqual(['endsAt']);
    expect(check({closesAt: '2027-07-01T21:00'})).toEqual(['closesAt']);
    expect(check({opensAt: '2027-07-01T18:00'})).toEqual(['opensAt']);
    expect(check({seats: 0})).toEqual(['seats']);
    expect(check({seats: 1.5})).toEqual(['seats']);
    expect(check({agenda: [{at: '2027-07-01T17:00', title: 'Early', speaker: ''}]})).toEqual(['agenda.0']);
    expect(check({agenda: Array.from({length: 31}, () => form.agenda[0])})).toEqual(['agenda']);
    expect(check({kinds: []})).toEqual(['kinds']);
    expect(check({kinds: Array.from({length: 11}, () => form.kinds[0])})).toEqual(['kinds']);
    expect(check({kinds: [{...form.kinds[0], perPerson: 21}]})).toEqual(['kinds.0']);
    expect(check({kinds: [{...form.kinds[0], priceKey: 'Not a key!'}]})).toEqual(['kinds.0']);
    expect(check({kinds: [{...form.kinds[0], seats: -1}]})).toEqual(['kinds.0']);
    // None: this one isn't sold any more.
    expect(check({kinds: [{...form.kinds[0], seats: 0}]})).toEqual([]);
    expect(Object.keys(parseEvent(null, now).fields).length).toBeGreaterThan(3);
  });
  it('a draft may still miss its place and its tickets', () => {
    expect(check({live: false, place: {kind: 'ADDRESS', value: ''}, kinds: []})).toEqual([]);
  });
});

describe('moving the start', () => {
  it('takes the end and the programme along, over midnight and back', () => {
    expect(movedAlong('2026-12-30T17:00', '2026-12-30T14:00', '2026-12-30T15:00')).toBe('2026-12-30T18:00');
    expect(movedAlong('2026-12-30T17:00', '2026-12-30T14:00', '2026-12-31T23:30')).toBe('2027-01-01T02:30');
    // While somebody types the year, digit by digit.
    const typing = movedAlong('2026-12-30T17:00', '2026-12-30T14:00', '0002-12-30T14:00');
    expect(movedAlong(typing, '0002-12-30T14:00', '2027-12-30T14:00')).toBe('2027-12-30T17:00');
    expect(movedAlong('', '2026-12-30T14:00', '2026-12-30T15:00')).toBe('');
  });
});
