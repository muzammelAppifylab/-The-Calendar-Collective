import {describe, expect, it} from 'vitest';

import {afterBookingUrl, calendarWords, cleanUtm, emailRefusal, linkValues, normalizeDomain, parseDomains, plural, prefillName, sayWith, themeAttr, utmOf} from '../src/lib/booking-page';
import {parseAppointment} from '../src/server/routes/appointments';
import {parseAnswers} from '../src/server/routes/bookings';
import {bookingSpan, computeSlots, type SlotRules} from '../src/server/slots';

/** The booking page's own rules (src/lib/booking-page.ts) and what the server makes of them: pure, no database. */

describe('email domains', () => {
  it('reads a domain however it is typed, and refuses what is not one', () => {
    expect(['@Acme.com', 'li@acme.com', 'https://acme.com/jobs?x=1', ' acme.com. '].map(normalizeDomain)).toEqual(Array(4).fill('acme.com'));
    expect(['acme', 'acme .com', '-a.com', 'a..com', '', '1.2.3.4'].map(normalizeDomain)).toEqual(Array(6).fill(null));
    expect(parseDomains('acme.com, @acme.com\nmail.example.org')).toEqual({domains: ['acme.com', 'mail.example.org'], bad: null});
    expect(parseDomains('acme.com nope')).toEqual({domains: ['acme.com'], bad: 'nope'});
  });

  it('allows or blocks a domain with its subdomains, never one that only ends alike', () => {
    expect(emailRefusal('ALLOW', ['acme.com'], 'li@ACME.com')).toBeNull();
    expect(emailRefusal('ALLOW', ['acme.com'], 'li@mail.acme.com')).toBeNull();
    expect(emailRefusal('ALLOW', ['acme.com'], 'li@notacme.com')).toBe('Only email addresses at acme.com can book this.');
    expect(emailRefusal('ALLOW', ['acme.com'], '"a@acme.com"@evil.test')).not.toBeNull();
    expect(emailRefusal('ALLOW', ['a.com', 'b.com'], null)).toBe('Only email addresses at a.com or b.com can book this.');
    expect(emailRefusal('BLOCK', ['gmail.com'], 'li@gmail.com')).toContain('gmail.com');
    expect(emailRefusal('BLOCK', ['gmail.com'], 'li@acme.com')).toBeNull();
    expect(emailRefusal('ANY', [], 'li@gmail.com')).toBeNull();
  });
});

describe('links', () => {
  it('keeps the known campaign tags, cleaned and short', () => {
    expect(utmOf(new URLSearchParams('utm_source=google&utm_campaign=%20spring%0Asale%20&utm_id=7'))).toEqual({source: 'google', campaign: 'spring sale'});
    expect(cleanUtm({source: 'x'.repeat(500), medium: 7, other: 'a'})).toEqual({source: 'x'.repeat(100)});
    for (const junk of [null, 'a', [], {}, {source: ' '}]) expect(cleanUtm(junk)).toBeNull();
  });

  it('takes only what the form can be filled with', () => {
    expect(linkValues(new URLSearchParams('name=Maria%20Lopez&a1=Yes&a99=no&token=secret&utm_source=x'))).toEqual({name: 'Maria Lopez', a1: 'Yes', utm_source: 'x'});
    expect(prefillName({name: 'Maria Lopez Ruiz'})).toEqual({first: 'Maria', last: 'Lopez Ruiz'});
    expect(prefillName({name: 'Maria Lopez', first_name: 'Ana'})).toEqual({first: 'Ana', last: 'Lopez'});
  });

  it('adds the details to the thank-you page only when asked, and keeps its address', () => {
    const b = {service: 'Intro & call', startsAt: 's', endsAt: 'e', timezone: 'UTC', host: null, firstName: 'Li', lastName: 'Wu', email: 'li@example.test', utm: {source: 'google'}};
    expect(afterBookingUrl(null, true, b)).toBeNull();
    expect(afterBookingUrl('https://a.test/?x=1', false, b)).toBe('https://a.test/?x=1');
    const url = new URL(afterBookingUrl('https://a.test/?x=1#top', true, b)!);
    expect(Object.fromEntries(url.searchParams)).toEqual({x: '1', service: 'Intro & call', start: 's', end: 'e', timezone: 'UTC', first_name: 'Li', last_name: 'Wu', email: 'li@example.test', utm_source: 'google'});
    expect(url.hash).toBe('#top');
  });
});

describe('own words', () => {
  it('makes plurals', () => {
    expect(['Coach', 'Party', 'Person', 'Day', 'Guide', 'Box'].map(plural)).toEqual(['Coaches', 'Parties', 'People', 'Days', 'Guides', 'Boxes']);
  });

  it('swaps our words in our sentences, with the right article and capital', () => {
    const say = sayWith({wordHost: 'Artist', wordGuest: 'Friend', wordEvent: 'Session'});
    expect(say('Book an appointment. The host calls you. Hosts and guests.')).toBe('Book a session. The artist calls you. Artists and friends.');
    expect(say('A host')).toBe('An artist');
    expect(say('ghosts and hosting')).toBe('ghosts and hosting');
    expect(sayWith({wordHost: null, wordGuest: null, wordEvent: null})('the host')).toBe('the host');
    expect(sayWith(undefined)('the host')).toBe('the host');
  });

  it('fills a calendar entry once, and leaves no hanging word when nobody is named', () => {
    const a = {title: 'Yoga', calendarTitle: '{service} with {client}', calendarText: 'Bring a mat, {client}.'};
    expect(calendarWords(a, {client: 'Li', host: 'Ana'})).toEqual({title: 'Yoga with Li', text: 'Bring a mat, Li.'});
    expect(calendarWords(a, {client: null, host: null}).title).toBe('Yoga');
    expect(calendarWords({...a, calendarTitle: '{client}'}, {client: '{host}', host: 'Ana'}).title).toBe('{host}');
    expect(calendarWords({title: 'Yoga', calendarTitle: '', calendarText: ''}, {client: 'Li', host: null})).toEqual({title: 'Yoga', text: null});
  });

  it('names the look for the page', () => {
    expect([themeAttr('LIGHT'), themeAttr('DARK'), themeAttr('AUTO'), themeAttr(undefined)]).toEqual(['light', 'dark', null, 'light']);
  });
});

describe('dates a service can be booked', () => {
  const rules = (over: Partial<SlotRules> = {}): SlotRules => ({
    appointmentId: 1, durationMin: 60, slotStepMin: null, bufferBeforeMin: 0, bufferAfterMin: 0, capacity: 1, minNoticeMin: 0, bookingWindowDays: 3, timezone: 'America/New_York',
    weekly: Array.from({length: 7}, (_, weekday) => ({weekday, startMin: 540, endMin: 600})), overrides: [], ...over,
  });
  const now = new Date('2026-11-01T12:00:00Z');
  const days = (r: SlotRules) => computeSlots(r, [], {start: now, end: new Date('2028-01-01T00:00:00Z')}, now).map(s => s.start.toISOString().slice(0, 10));

  it('replaces the days ahead with whole days in its own zone', () => {
    expect(days(rules({bookingFrom: '2026-12-10', bookingUntil: '2026-12-12'}))).toEqual(['2026-12-10', '2026-12-11', '2026-12-12']);
    // One date alone never counts.
    expect(days(rules({bookingFrom: '2026-12-10', bookingUntil: null}))).toEqual(days(rules()));
    expect(days(rules({bookingFrom: '2026-10-01', bookingUntil: '2026-10-05'}))).toEqual([]);
  });

  it('keeps the notice, and never opens more than a year ahead', () => {
    const span = bookingSpan(rules({bookingFrom: '2026-10-01', bookingUntil: '2028-10-01', minNoticeMin: 60}), now);
    expect(span.opens).toBe(now.getTime() + 3_600_000);
    expect(span.closes).toBe(now.getTime() + 365 * 86_400_000 + 1);
  });
});

describe('the service form', () => {
  const parse = (over: Record<string, unknown>) => parseAppointment(over, true);

  it('checks the dates together', () => {
    expect(parse({bookingFrom: '2026-12-01', bookingUntil: '2026-12-31'}).input.bookingDates).toEqual({from: '2026-12-01', until: '2026-12-31'});
    expect(parse({bookingFrom: null, bookingUntil: null}).input.bookingDates).toBeNull();
    expect(parse({bookingFrom: '2026-12-01'}).fields).toHaveProperty('bookingUntil');
    expect(parse({bookingFrom: '2026-02-30', bookingUntil: '2026-12-31'}).fields).toHaveProperty('bookingFrom');
    expect(parse({bookingFrom: '2026-12-02', bookingUntil: '2026-12-01'}).fields).toHaveProperty('bookingUntil');
    expect(parse({bookingFrom: '2026-01-01', bookingUntil: '2027-01-02'}).fields).toHaveProperty('bookingUntil');
  });

  it('never saves an email rule without domains, or domains without a rule', () => {
    expect(parse({emailRule: 'ALLOW', emailDomains: ['@Acme.com', 'acme.com']}).input).toMatchObject({emailRule: 'ALLOW', emailDomains: ['acme.com']});
    expect(parse({emailRule: 'ANY', emailDomains: ['acme.com']}).input).toMatchObject({emailRule: 'ANY', emailDomains: []});
    expect(parse({emailRule: 'BLOCK', emailDomains: []}).fields).toHaveProperty('emailDomains');
    expect(parse({emailRule: 'ALLOW', emailDomains: ['nope']}).fields).toHaveProperty('emailDomains');
    expect(parse({emailDomains: ['acme.com']}).fields).toHaveProperty('emailRule');
  });

  it('a follow-on question names an earlier question and an answer it has', () => {
    const first = {label: 'New here?', kind: 'checkbox'};
    const then = (showIf: unknown) => parse({questions: [first, {label: 'Who sent you?', kind: 'text', showIf}]});
    expect(then({position: 0, answer: 'Yes'}).input.questions![1]!.showIf).toEqual({position: 0, answer: 'Yes'});
    expect(then(null).input.questions![1]!.showIf).toBeNull();
    for (const bad of [{position: 1, answer: 'Yes'}, {position: 0, answer: 'Maybe'}, {position: -1, answer: 'Yes'}, {position: 0}]) expect(then(bad).fields).toHaveProperty('questions');
  });
});

describe('follow-on answers', () => {
  const q = (id: number, kind: 'radio' | 'text', showIf: {position: number; answer: string} | null, options: string[] = []) => ({id, label: `Q${id}`, kind, required: true, options, showIf});
  const questions = [q(1, 'radio', null, ['A', 'B']), q(2, 'radio', {position: 0, answer: 'A'}, ['C', 'D']), q(3, 'text', {position: 1, answer: 'C'})];

  it('asks, needs and keeps only the questions that were shown', () => {
    expect(Object.keys(parseAnswers(questions, {'1': 'A'}).fields)).toEqual(['answers.2']);
    expect(Object.keys(parseAnswers(questions, {'1': 'A', '2': 'C'}).fields)).toEqual(['answers.3']);
    // Its parent wasn't asked: neither is it, whatever was sent.
    const {answers, fields} = parseAnswers(questions, {'1': 'B', '2': 'C', '3': 'left over'});
    expect(fields).toEqual({});
    expect(answers.map(a => a.questionId)).toEqual([1]);
  });
});
