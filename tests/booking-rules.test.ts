import {describe, expect, it} from 'vitest';

import {parseAppointment} from '../src/server/routes/appointments';
import {answersExcerpt, filterWindow, maskEmail, parseAnswers} from '../src/server/routes/bookings';

/** The booking platform's input rules and admin filters: pure parts, no database. */

describe('parseAppointment', () => {
  const valid = {
    title: 'Intro call',
    durationMin: 30,
    timezone: 'Europe/London',
    weeklyHours: [{weekday: 1, start: '09:00', end: '17:00'}],
    dateOverrides: [{date: '2026-12-24', closed: true}],
    questions: [{label: 'Topic', kind: 'select', required: true, options: ['A', 'B']}],
  };

  it('fills the chosen defaults on create', () => {
    const {input, fields} = parseAppointment(valid, false);
    expect(fields).toEqual({});
    expect(input).toMatchObject({
      type: 'STANDARD',
      status: 'DRAFT',
      locationKind: 'ONLINE',
      bookingWindowDays: 60,
      minNoticeMin: 240,
      capacity: 1,
      bufferBeforeMin: 0,
      bufferAfterMin: 0,
      weeklyHours: [{weekday: 1, startMin: 540, endMin: 1020}],
      dateOverrides: [{date: '2026-12-24', startMin: null, endMin: null}],
    });
  });

  it('an edit touches only what it names', () => {
    const {input, fields} = parseAppointment({capacity: 4}, true);
    expect(fields).toEqual({});
    expect(input).toEqual({capacity: 4});
  });

  it('refuses bad values with words per field', () => {
    const {fields} = parseAppointment(
      {
        title: '',
        durationMin: 3,
        type: 'VIP',
        timezone: 'Nowhere/Land',
        meetingUrl: 'javascript:alert(1)',
        confirmationRedirectUrl: 'http://example.com',
        weeklyHours: [
          {weekday: 1, start: '09:00', end: '12:00'},
          {weekday: 1, start: '11:00', end: '13:00'},
        ],
        priceKeys: ['Bad Key'],
        slug: 'manage',
      },
      false
    );
    expect(Object.keys(fields).sort()).toEqual(
      ['confirmationRedirectUrl', 'durationMin', 'meetingUrl', 'priceKeys', 'slug', 'timezone', 'title', 'type', 'weeklyHours'].sort()
    );
    expect(fields.weeklyHours).toMatch(/overlap/);
  });

  it('a closed date cannot also have hours', () => {
    const {fields} = parseAppointment(
      {
        dateOverrides: [
          {date: '2026-12-24', closed: true},
          {date: '2026-12-24', closed: false, start: '09:00', end: '10:00'},
        ],
      },
      true
    );
    expect(fields.dateOverrides).toBeDefined();
  });
});

describe('parseAnswers', () => {
  const questions = [
    {id: 1, label: 'Topic', kind: 'select' as const, required: true, options: ['A', 'B']},
    {id: 2, label: 'Phone', kind: 'phone' as const, required: false, options: []},
    {id: 3, label: 'Terms', kind: 'checkbox' as const, required: true, options: []},
  ];

  it('keeps a snapshot with the labels', () => {
    const {answers, fields} = parseAnswers(questions, {'1': 'B', '2': '+44 20 7946 0000', '3': true, '99': 'ignored'});
    expect(fields).toEqual({});
    expect(answers).toEqual([
      {questionId: 1, label: 'Topic', value: 'B'},
      {questionId: 2, label: 'Phone', value: '+44 20 7946 0000'},
      {questionId: 3, label: 'Terms', value: 'Yes'},
    ]);
  });

  it('names each wrong answer', () => {
    const {fields} = parseAnswers(questions, {'1': 'C', '2': 'call me'});
    expect(Object.keys(fields).sort()).toEqual(['answers.1', 'answers.2', 'answers.3']);
  });
});

describe('filterWindow', () => {
  const now = new Date('2026-11-04T15:00:00Z'); // a Wednesday

  it('today, this week (from Monday) and this month in the admin zone', () => {
    expect(filterWindow('today', 'UTC', now)).toEqual({start: new Date('2026-11-04T00:00:00Z'), end: new Date('2026-11-05T00:00:00Z'), order: 'asc'});
    expect(filterWindow('week', 'UTC', now)).toEqual({start: new Date('2026-11-02T00:00:00Z'), end: new Date('2026-11-09T00:00:00Z'), order: 'asc'});
    expect(filterWindow('month', 'UTC', now)).toEqual({start: new Date('2026-11-01T00:00:00Z'), end: new Date('2026-12-01T00:00:00Z'), order: 'asc'});
    expect(filterWindow('today', 'Asia/Tokyo', now).start).toEqual(new Date('2026-11-04T15:00:00Z')); // midnight Nov 5 in Tokyo
  });

  it('range, upcoming and past', () => {
    expect(filterWindow('range', 'UTC', now, '2026-12-01', '2026-12-31')).toEqual({
      start: new Date('2026-12-01T00:00:00Z'),
      end: new Date('2027-01-01T00:00:00Z'),
      order: 'asc',
    });
    expect(filterWindow('upcoming', 'UTC', now)).toEqual({start: now, order: 'asc'});
    expect(filterWindow('past', 'UTC', now)).toEqual({end: now, order: 'desc'});
    expect(filterWindow('month', 'UTC', new Date('2026-12-15T00:00:00Z')).end).toEqual(new Date('2027-01-01T00:00:00Z'));
  });
});

describe('maskEmail', () => {
  it('shows the first letter and the domain only', () => {
    expect(maskEmail('maria@example.com')).toBe('m•••@example.com');
  });
});

describe('answersExcerpt', () => {
  it('shows the first answer, cut to 80 characters', () => {
    expect(answersExcerpt([{questionId: 1, label: 'Topic', value: 'Pricing'}])).toBe('Topic: Pricing');
    const long = answersExcerpt([{questionId: 1, label: 'Notes', value: 'x'.repeat(200)}])!;
    expect(long).toHaveLength(80);
    expect(long.endsWith('…')).toBe(true);
    expect(answersExcerpt([])).toBeNull();
    expect(answersExcerpt(null)).toBeNull();
  });
});
