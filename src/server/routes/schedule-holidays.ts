import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {BOOKING_LIMITS as L, type HolidayCountries, type HolidayList, type HolidaysAdded} from '../../lib/booking';
import {audit} from '../../platform/auth';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {holidayData, holidaysOf} from '../holidays';
import {PERMISSIONS} from '../permissions';
import {clearAppointmentCaches} from './appointments';
import {ownScope} from './schedules';

/**
 * Public holidays as days off (Availability › a schedule › Add public holidays). Mounted at `/schedules`, before
 * routes/schedules.ts (`/holidays` is no schedule's id). Holders of `site:schedule:manage` (every host's schedules) or
 * `site:schedule:manage_own` (their own):
 *   GET  /site-api/schedules/holidays                          the countries and years there are dates for
 *   GET  /site-api/schedules/holidays?country=GB&years=2027,2028   that country's holidays, by date
 *   POST /site-api/schedules/:id/holidays  {dates}             each becomes a closed date of the schedule
 * A date the schedule already has (closed, or with its own hours) is left as it is, so adding twice changes nothing.
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v: unknown): v is string => typeof v === 'string' && DATE_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);

const listQuery = validator('query', (value, c) => {
  const country = typeof value.country === 'string' ? value.country : '';
  if (!country) return {country: null, years: []};
  const years = typeof value.years === 'string' && /^\d{4}(,\d{4}){0,2}$/.test(value.years) ? value.years.split(',').map(Number) : [];
  return /^[A-Z]{2}$/.test(country) && years.length ? {country, years} : c.json(problem('invalid_input', 'Choose a country and 1 to 3 years.'), 422);
});

const datesBody = validator('json', (value, c) => {
  const dates = (value as {dates?: unknown} | null)?.dates;
  if (!Array.isArray(dates) || !dates.length || dates.length > L.dateOverrides || !dates.every(isDate)) {
    return c.json(problem('invalid_input', `Choose 1 to ${L.dateOverrides} dates.`), 422);
  }
  return {dates: [...new Set(dates as string[])].sort()};
});

const notFound = (c: Context) => c.json(problem('not_found', 'No such schedule.'), 404);

export const scheduleHolidayRoutes = new Hono()
  .get('/holidays', listQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), async c => {
    const {country, years} = c.req.valid('query');
    c.header('Cache-Control', 'private, max-age=86400');
    const data = await holidayData();
    if (!country) return c.json({countries: Object.keys(data.countries), from: data.from, to: data.to} satisfies HolidayCountries);
    const items = years.every(year => year >= data.from && year <= data.to) ? await holidaysOf(country, years) : null;
    if (!items) return c.json(problem('not_found', 'There are no dates for that country and those years.'), 404);
    return c.json({country, items} satisfies HolidayList);
  })

  .post('/:id/holidays', datesBody, withViewer, requireAuth, requirePermission(PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const {dates} = c.req.valid('json');
    const db = c.var.db;
    const id = Number(c.req.param('id'));
    const {all, people} = await ownScope(c);
    const found = Number.isSafeInteger(id) && id > 0 ? await db.availabilitySchedule.findFirst({where: {id, ...(all ? {} : {ownerId: {in: people}})}, select: {id: true}}) : null;
    if (!found) return notFound(c);
    // The schedule's row is locked first, so two presses at once can't both add a date (or pass the cap together).
    const result = await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1 FROM "availability_schedules" WHERE "id" = ${found.id} FOR UPDATE`;
      const kept = await tx.dateOverride.findMany({where: {scheduleId: found.id}, select: {date: true}, take: L.dateOverrides});
      const has = new Set(kept.map(o => o.date.toISOString().slice(0, 10)));
      const fresh = dates.filter(d => !has.has(d));
      if (kept.length + fresh.length > L.dateOverrides) return null;
      if (fresh.length) {
        await tx.dateOverride.createMany({data: fresh.map(d => ({scheduleId: found.id, date: new Date(`${d}T00:00:00Z`)}))});
        await tx.availabilitySchedule.update({where: {id: found.id}, data: {updatedAt: new Date()}, select: {id: true}});
      }
      return {added: fresh.length, skipped: dates.length - fresh.length};
    });
    if (!result) {
      return c.json(problem('too_many_dates', `A schedule keeps at most ${L.dateOverrides} special dates. Remove some that have passed first.`), 409);
    }
    if (result.added) {
      await Promise.all([
        clearAppointmentCaches(db, {scheduleId: found.id}),
        audit(db, {actorUserId: c.var.viewer.id, action: 'schedule_holidays_added', target: ['schedule', found.id], meta: {added: result.added}}),
      ]);
    }
    return c.json(result satisfies HolidaysAdded);
  });
