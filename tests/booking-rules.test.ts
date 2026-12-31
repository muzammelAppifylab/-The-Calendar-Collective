import {describe, expect, it} from 'vitest';

import {maskPhone, normalizePhone} from '../src/lib/booking';
import {durationPlan, parseAppointment, parseLocations} from '../src/server/routes/appointments';
import {answersExcerpt, filterWindow, maskedAnswers, maskEmail, nameWhere, parseAdminFilter, timeWhere} from '../src/server/booking-queries';
import {chooseLocation, parseAnswers} from '../src/server/routes/bookings';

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
      status: 'DRAFT',
      locations: [{kind: 'PLATFORM_MEETING', value: null}],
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
      ['confirmationRedirectUrl', 'durationMin', 'meetingUrl', 'priceKeys', 'slug', 'timezone', 'title', 'weeklyHours'].sort()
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
    {id: 1, label: 'Topic', kind: 'select' as const, required: true, options: ['A', 'B'], showIf: null},
    {id: 2, label: 'Phone', kind: 'phone' as const, required: false, options: [], showIf: null},
    {id: 3, label: 'Terms', kind: 'checkbox' as const, required: true, options: [], showIf: null},
  ];

  it('keeps a snapshot with the labels', () => {
    const {answers, fields} = parseAnswers(questions, {'1': 'B', '2': '+44 20 7946 0000', '3': true, '99': 'ignored'});
    expect(fields).toEqual({});
    expect(answers).toEqual([
      {questionId: 1, label: 'Topic', kind: 'select', value: 'B'},
      {questionId: 2, label: 'Phone', kind: 'phone', value: '+44 20 7946 0000'},
      {questionId: 3, label: 'Terms', kind: 'checkbox', value: 'Yes'},
    ]);
  });

  const more = [
    {id: 4, label: 'Interests', kind: 'checkboxes' as const, required: true, options: ['Yoga', 'Pilates', 'Running'], showIf: null},
    {id: 5, label: 'Level', kind: 'radio' as const, required: false, options: ['New', 'Regular'], showIf: null},
    {id: 6, label: 'Work email', kind: 'email' as const, required: false, options: [], showIf: null},
    {id: 7, label: 'Group size', kind: 'number' as const, required: false, options: [], showIf: null},
    {id: 8, label: 'Start date', kind: 'date' as const, required: false, options: [], showIf: null},
    {id: 9, label: 'Website', kind: 'url' as const, required: false, options: [], showIf: null},
  ];

  it('keeps several ticked choices in the host order, each once', () => {
    const {answers, fields} = parseAnswers(more, {
      '4': ['Running', 'Yoga', 'Yoga'],
      '5': 'Regular',
      '6': 'li@example.com',
      '7': '3.5',
      '8': '2026-03-14',
      '9': 'https://example.com/about',
    });
    expect(fields).toEqual({});
    expect(answers).toEqual([
      {questionId: 4, label: 'Interests', kind: 'checkboxes', value: 'Yoga, Running', values: ['Yoga', 'Running']},
      {questionId: 5, label: 'Level', kind: 'radio', value: 'Regular'},
      {questionId: 6, label: 'Work email', kind: 'email', value: 'li@example.com'},
      {questionId: 7, label: 'Group size', kind: 'number', value: '3.5'},
      {questionId: 8, label: 'Start date', kind: 'date', value: '2026-03-14'},
      {questionId: 9, label: 'Website', kind: 'url', value: 'https://example.com/about'},
    ]);
  });

  it('refuses unknown choices, a missing required tick and badly formed answers', () => {
    const {fields} = parseAnswers(more, {'4': [], '5': 'Expert', '6': 'li@', '7': 'three', '8': '2026-02-30', '9': 'javascript:alert(1)'});
    expect(fields).toEqual({
      'answers.4': 'Choose at least one option.',
      'answers.5': 'Choose one of the options.',
      'answers.6': 'Enter an email address like name@example.com.',
      'answers.7': 'Enter a number, like 12 or 3.5.',
      'answers.8': 'Enter a date like 2026-03-14.',
      'answers.9': 'Enter a link that starts with https://.',
    });
    expect(parseAnswers(more, {'4': ['Yoga', 'Swimming']}).fields['answers.4']).toBe('Choose from the options shown.');
    expect(parseAnswers(more, {'4': [{}]}).fields['answers.4']).toBe('Choose from the options shown.');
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

describe('the staff list', () => {
  const now = new Date('2026-11-04T15:00:00Z');
  it('one going on now is still upcoming; past is what is over, or a no-show', () => {
    expect(timeWhere('upcoming', now)).toMatchObject({endsAt: {gt: now}});
    expect(timeWhere('past', now)).toEqual({startsAt: {lt: now}, OR: [{endsAt: {lte: now}}, {status: 'NO_SHOW'}]});
    expect(parseAdminFilter({when: 'week', time: 'past'})).toMatchObject({when: 'week', time: 'past'});
    expect(parseAdminFilter({when: 'week', time: 'soon'})).toHaveProperty('fields.time');
  });
  it('a full name is found: every word is in the first or the last name', () => {
    expect((nameWhere('Jo  Example').AND as unknown[]).length).toBe(2);
  });
  it('addresses and phone numbers in the answers are masked, the rest is not', () => {
    const answers = [
      {questionId: 1, label: 'Phone', kind: 'phone' as const, value: '+442079460000'},
      {questionId: 2, label: 'Email', kind: 'email' as const, value: 'maria@example.com'},
      {questionId: 3, label: 'Topic', kind: 'text' as const, value: 'Prices'},
    ];
    expect(maskedAnswers(answers).map(a => a.value)).toEqual(['•••• 0000', 'm•••@example.com', 'Prices']);
    expect(answersExcerpt(answers)).toBe('Topic: Prices');
    expect(answersExcerpt(answers, true)).toBe('Phone: +442079460000');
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
    expect(answersExcerpt([{questionId: 1, label: 'What would you like to cover?', value: 'Plan'}])).toBe('What would you like to cover? Plan');
    const long = answersExcerpt([{questionId: 1, label: 'Notes', value: 'x'.repeat(200)}])!;
    expect(long).toHaveLength(80);
    expect(long.endsWith('…')).toBe(true);
    expect(answersExcerpt([])).toBeNull();
    expect(answersExcerpt(null)).toBeNull();
  });
});

describe('locations and durations (step 2.4)', () => {
  it('normalizePhone keeps E.164 only; maskPhone shows the last four digits', () => {
    expect(normalizePhone('+44 20 7946 0000')).toBe('+442079460000');
    expect(normalizePhone('0044 (20) 7946-0000')).toBe('+442079460000');
    for (const bad of ['', '12345', '020 7946 0000', '+0 20 7946 0000', '+1234', '+1 234 567 890 123 456', 'call me', 42, null]) {
      expect(normalizePhone(bad)).toBeNull();
    }
    expect(maskPhone('+442079460000')).toBe('•••• 0000');
  });

  it('parseLocations checks each kind, its value and duplicates', () => {
    const fields: Record<string, string> = {};
    expect(
      parseLocations(
        [{kind: 'PHONE_HOST', value: '+1 (415) 555-0100'}, {kind: 'IN_PERSON', value: '  1 Example Street  '}, {kind: 'PHONE_INVITEE', value: 'ignored'}],
        fields
      )
    ).toEqual([
      {kind: 'PHONE_HOST', value: '+14155550100'},
      {kind: 'IN_PERSON', value: '1 Example Street'},
      {kind: 'PHONE_INVITEE', value: null},
    ]);
    expect(fields).toEqual({});
    for (const bad of [[], 'x', [{kind: 'LINK', value: 'javascript:alert(1)'}], [{kind: 'PLATFORM_MEETING'}, {kind: 'PLATFORM_MEETING'}], Array(6).fill({kind: 'PHONE_INVITEE'})]) {
      const f: Record<string, string> = {};
      expect(parseLocations(bad, f)).toBeUndefined();
      expect(Object.keys(f)).toEqual(['locations']);
    }
  });

  it('durationPlan puts the default first, caps the list and keeps several durations for one-to-one', () => {
    expect(durationPlan({durationMin: 30, durationOptions: [60, 30, 15]}, {durationMin: 45, options: []}, 1)).toEqual({durationMin: 30, durationOptions: [30, 60, 15]});
    expect(durationPlan({durationOptions: [60, 30]}, {durationMin: 45, options: []}, 1)).toEqual({durationMin: 60, durationOptions: [60, 30]});
    expect(durationPlan({durationMin: 20}, {durationMin: 30, options: [30, 60]}, 1)).toEqual({durationMin: 20, durationOptions: [20, 30, 60]});
    expect(durationPlan({durationOptions: []}, {durationMin: 30, options: [30, 60]}, 1)).toEqual({durationMin: 30, durationOptions: []});
    expect(durationPlan({durationMin: 30, durationOptions: [15, 45, 60, 90]}, {durationMin: 30, options: []}, 1)).toHaveProperty('fields.durationOptions');
    expect(durationPlan({durationOptions: [30, 60]}, {durationMin: 30, options: []}, 4)).toHaveProperty('fields.durationOptions');
    expect(durationPlan({}, {durationMin: 30, options: []}, 4)).toEqual({durationMin: 30, durationOptions: []});
  });

  it('chooseLocation takes a position or a kind, needs a choice among several and the invitee number for PHONE_INVITEE', () => {
    const places = [
      {kind: 'PLATFORM_MEETING', value: null},
      {kind: 'PHONE_INVITEE', value: null},
      {kind: 'LINK', value: 'https://meet.example.test/room'},
    ] as const;
    expect(chooseLocation(places, 2, null)).toEqual({location: {kind: 'LINK', value: 'https://meet.example.test/room'}});
    expect(chooseLocation(places, 'PLATFORM_MEETING', null)).toEqual({location: {kind: 'PLATFORM_MEETING', value: null}});
    expect(chooseLocation(places, null, null)).toEqual({fields: {location: 'Choose where to meet.'}});
    expect(chooseLocation(places, 3, null)).toHaveProperty('fields.location');
    expect(chooseLocation(places, 'IN_PERSON', null)).toHaveProperty('fields.location');
    expect(chooseLocation(places, 1, null)).toHaveProperty('fields.phone');
    expect(chooseLocation(places, 1, '12345')).toHaveProperty('fields.phone');
    expect(chooseLocation(places, 1, '+44 20 7946 0000')).toEqual({location: {kind: 'PHONE_INVITEE', value: '+442079460000'}});
    expect(chooseLocation([places[0]], null, null)).toEqual({location: {kind: 'PLATFORM_MEETING', value: null}});
  });
});

describe('guests and cutoff (step 2.5)', () => {
  it('parseGuests: at most 10, each an address, lower-cased, each once, blanks skipped', async () => {
    const {parseGuests} = await import('../src/server/routes/bookings');
    expect(parseGuests(undefined)).toEqual({guests: []});
    expect(parseGuests(['Ana@Example.com', ' ana@example.com ', '', 'ben@example.com'])).toEqual({guests: ['ana@example.com', 'ben@example.com']});
    expect(parseGuests(Array.from({length: 10}, (_, i) => `g${i}@example.com`))).toEqual({guests: Array.from({length: 10}, (_, i) => `g${i}@example.com`)});
    expect(parseGuests(Array.from({length: 11}, (_, i) => `g${i}@example.com`))).toEqual({fields: {guests: 'Add at most 10 guests.'}});
    expect(parseGuests(['ok@example.com', 'not an email'])).toMatchObject({fields: {'guests.1': expect.any(String)}});
    expect(parseGuests([42])).toMatchObject({fields: {'guests.0': expect.any(String)}});
    expect(parseGuests('ana@example.com')).toMatchObject({fields: {guests: expect.any(String)}});
  });

  it('cutoffText and changeWindowText', async () => {
    const {cutoffText, changeWindowText} = await import('../src/lib/booking');
    expect([0, 1, 90, 60, 240, 1440, 2160, 2880].map(cutoffText)).toEqual(['the start', '1 minute', '90 minutes', '1 hour', '4 hours', '1 day', '36 hours', '2 days']);
    expect(changeWindowText(240)).toBe('up to 4 hours before the start');
    expect(changeWindowText(0)).toBe('until the start');
  });

  it('parseAppointment: allowGuests on by default, a cutoff of 0 to 43200 minutes or empty', () => {
    const base = {title: 'Call', durationMin: 30, timezone: 'UTC', weeklyHours: [{weekday: 1, start: '09:00', end: '17:00'}]};
    expect(parseAppointment(base, false).input).toMatchObject({allowGuests: true});
    expect(parseAppointment({...base, allowGuests: false, cancelCutoffMin: 1440}, false).input).toMatchObject({allowGuests: false, cancelCutoffMin: 1440});
    expect(parseAppointment({...base, cancelCutoffMin: null}, false).input).toMatchObject({cancelCutoffMin: null});
    expect(parseAppointment({...base, cancelCutoffMin: 43201}, false).fields).toHaveProperty('cancelCutoffMin');
    expect(parseAppointment({...base, cancelCutoffMin: -1}, false).fields).toHaveProperty('cancelCutoffMin');
  });
});
