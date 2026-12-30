import {expect, it, vi} from 'vitest';

/** The 15-minute clean-up: one step that fails holds back none of the others, and the job is tried again. */
const ran: string[] = [];
const step = (name: string) => async () => void ran.push(name);

vi.mock('../src/platform/db', async original => ({...(await original<object>()), getDb: () => ({})}));
vi.mock('../src/server/booking-notices', async original => ({
  ...(await original<object>()),
  runBookingCleanup: async () => {
    throw new Error('Database busy');
  },
}));
vi.mock('../src/server/exports', async original => ({...(await original<object>()), purgeExports: step('exports')}));
vi.mock('../src/server/effects', async original => ({...(await original<object>()), scheduleNextRun: step('next run')}));
vi.mock('../src/server/calendar-sync', async original => ({...(await original<object>()), askForCalendarSync: step('calendars')}));
vi.mock('../src/server/contact-reminders', async original => ({...(await original<object>()), sendContactReminders: step('reminders'), purgeContactLeftovers: step('leftovers')}));
vi.mock('../src/server/waitlist', async original => ({...(await original<object>()), waitlistCleanup: step('waiting list')}));

it('a step that fails holds back none of the others, and the job fails so it is tried again', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const {background} = await import('../src/server/background');
  await expect(background.handlers['booking-cleanup']!({}, {} as never)).rejects.toThrow('Database busy');
  expect(ran).toEqual(['exports', 'next run', 'calendars', 'reminders', 'leftovers', 'waiting list']);
});
