import {describe, expect, it} from 'vitest';

import {isFreeMail, needsApproval} from '../src/lib/approval';
import {bookingData} from '../src/lib/booking-page';
import type {PublicAppointment} from '../src/lib/booking';

const now = new Date('2026-01-10T10:00:00Z');
const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000);
const ask = (approval: 'OFF' | 'ALWAYS' | 'SHORT_NOTICE' | 'FREE_EMAIL', over: Partial<{hours: number; email: string | null; offers: number; paid: boolean}> = {}) =>
  needsApproval({approval, approvalNoticeMin: 1440, paid: over.paid ?? false}, {start: at(over.hours ?? 48), now, email: over.email === undefined ? 'maria@acme.test' : over.email, offers: over.offers ?? 1});

describe('when a booking waits for its host', () => {
  it('never, always, or when several times are offered', () => {
    expect([ask('OFF'), ask('ALWAYS'), ask('OFF', {offers: 2})]).toEqual([false, true, true]);
  });
  it('when it starts soon: less than the notice, not exactly it', () => {
    expect([ask('SHORT_NOTICE', {hours: 23}), ask('SHORT_NOTICE', {hours: 24}), ask('SHORT_NOTICE', {hours: 25})]).toEqual([true, false, false]);
  });
  it('from a free address, or none', () => {
    expect([ask('FREE_EMAIL'), ask('FREE_EMAIL', {email: 'a@gmail.com'}), ask('FREE_EMAIL', {email: null})]).toEqual([false, true, true]);
  });
  it('never when it is paid', () => {
    expect([ask('ALWAYS', {paid: true}), ask('OFF', {paid: true, offers: 3})]).toEqual([false, false]);
  });
  it('always when it is approved first and paid then, whatever `approval` says', () => {
    const s = {approval: 'OFF', approvalNoticeMin: 1440, paid: true} as const;
    expect([needsApproval({...s, approveThenPay: true}, {start: at(48), now, email: null, offers: 1}), needsApproval({...s, approveThenPay: false}, {start: at(48), now, email: null, offers: 1})]).toEqual([true, false]);
  });
  it('free mail companies, their country versions, and nobody else', () => {
    expect(['a@Gmail.com', 'a@yahoo.co.uk', 'a@hotmail.fr', 'a@outlook.com.br'].map(isFreeMail)).toEqual([true, true, true, true]);
    expect(['a@acme.test', 'a@gmail.com.evil.test', 'a@notgmail.com', '', null].map(isFreeMail)).toEqual([false, false, false, false, false]);
  });
});

it('what a booking page tells its script', () => {
  const a = {slug: 'x', title: 'X', host: null, capacity: 1, bookingWindowDays: 30, bookingFrom: null, bookingUntil: null, lockTimezone: false, timezone: 'UTC', locations: [{}], guestBookingAllowed: true, free: true, approval: 'ALWAYS', approvalNoticeMin: 60, offerTimes: 0, holdMin: 5} as unknown as PublicAppointment;
  expect(bookingData(a, {wordHost: null, wordGuest: null, wordEvent: null})).toMatchObject({'data-slug': 'x', 'data-guest': '1', 'data-paid': '0', 'data-approval': 'ALWAYS', 'data-hold': 5, 'data-zone': undefined, 'data-words': undefined});
  expect(JSON.parse(String(bookingData(a, {wordHost: 'Coach', wordGuest: null, wordEvent: null})['data-words']))).toEqual({wordHost: 'Coach', wordGuest: null, wordEvent: null});
});
