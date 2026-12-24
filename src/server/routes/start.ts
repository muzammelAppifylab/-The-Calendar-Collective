import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import type {Prisma} from '../../generated/prisma/client';
import {LINK_TOKEN_RE, SLUG_RE} from '../../lib/booking';
import {carriedValues, type PublicForm, ROUTING_LIMITS as L, type StartAnswer} from '../../lib/routing';
import type {PrismaClient} from '../../platform/db';
import {problem, withDb} from '../../platform/guards';
import {newManageToken} from '../booking-notices';
import {answerIn} from '../client-language';
import {decide, formSelect, toForm} from '../routing';
import {startedBy} from '../started';
import {loadLiveAppointment} from './appointments';
import {overLimit, parseAnswers, tooMany} from './bookings';

/**
 * Forms that send people to the right place, for visitors (docs/API.md; staff: routes/routing.ts):
 *
 *   GET  /site-api/start/:slug    a live form's questions
 *   POST /site-api/start          {form, answers} → where to; the answers are kept 90 days
 *   POST /site-api/start/carry    {token, appointment} → what the answers fill in on that booking form
 *
 * Inside another website the last two are `/embed-bookings/start` and `/embed-bookings/carry` (routes/embed-bookings.ts).
 * The token is a random secret only the visitor's own browser gets; it opens that one entry, for that one service, a few hours.
 */

const objectOf = (raw: unknown) => (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
const noForm = (c: Context) => c.json(problem('not_found', answerIn(c)('err.start.gone')), 404);

export const startBody = validator('json', (value, c) => {
  const v = objectOf(value);
  const form = typeof v.form === 'string' && SLUG_RE.test(v.form) && v.form.length <= L.slug.max ? v.form : null;
  if (!form) return noForm(c);
  const answers = objectOf(v.answers);
  return {form, answers: Object.keys(answers).length <= 50 ? answers : {}};
});

export const carryBody = validator('json', value => {
  const v = objectOf(value);
  return {
    token: typeof v.token === 'string' && LINK_TOKEN_RE.test(v.token) ? v.token : null,
    appointment: typeof v.appointment === 'string' && SLUG_RE.test(v.appointment) ? v.appointment : '',
  };
});

const loadLiveForm = async (db: PrismaClient, slug: string) => {
  const row = await db.routingForm.findFirst({where: {slug, status: 'LIVE'}, select: formSelect});
  return row && toForm(row);
};

/** The answers decide, are kept, and lead somewhere. */
export async function start(c: Context, db: PrismaClient, input: {form: string; answers: Record<string, unknown>}) {
  c.header('Cache-Control', 'private, no-store');
  const [over, form] = await Promise.all([overLimit(c, db, {kind: 'start'}), loadLiveForm(db, input.form)]);
  if (over) return tooMany(c);
  if (!form) return noForm(c);
  const {answers, fields} = parseAnswers(form.questions, input.answers, answerIn(c));
  if (Object.keys(fields).length) return c.json({...problem('invalid_input', Object.values(fields)[0]!), fields}, 422);
  let d = await decide(db, form, answers);
  const {token, hash} = await newManageToken();
  const keep = () =>
    db.routingEntry.create({
      data: {
        formId: form.id,
        tokenHash: hash,
        answers: answers as unknown as Prisma.InputJsonValue,
        email: answers.find(a => a.kind === 'email' && a.value)?.value.toLowerCase() ?? null,
        ruleId: d.won.id || null,
        // A rule without a name goes by its place at that moment ('' = "otherwise").
        ruleName: d.won.name || (d.at === null ? '' : `Rule ${d.at + 1}`),
        toKind: d.answer.to === 'PAGE' ? d.used.to : d.answer.to,
        toLabel: d.label,
        ...(d.answer.to === 'SERVICE' ? {appointmentId: d.appointmentId, tagIds: d.used.tags, nobody: d.used.nobody, nobodyText: d.used.nobodyText} : {}),
      },
      select: {id: true},
    });
  try {
    await keep();
  } catch (error) {
    // The form was changed, or the service deleted, in this moment: decided again, by what there is now.
    if ((error as {code?: unknown} | null)?.code !== 'P2003') throw error;
    const now = await loadLiveForm(db, input.form);
    if (!now || now.id !== form.id) return noForm(c);
    d = await decide(db, now, answers);
    await keep();
  }
  const answer: StartAnswer = d.answer.to === 'SERVICE' ? {to: 'SERVICE', slug: d.answer.slug, token} : d.answer;
  return c.json({answer});
}

export async function carry(c: Context, db: PrismaClient, input: {token: string | null; appointment: string}) {
  c.header('Cache-Control', 'private, no-store');
  const a = input.token ? await loadLiveAppointment(db, input.appointment) : null;
  const started = a && (await startedBy(db, input.token, a.id));
  return c.json({values: started ? carriedValues(started.answers, a.questions) : {}});
}

export const startRoutes = new Hono()
  .get('/:slug', withDb, async c => {
    const slug = c.req.param('slug');
    const form = SLUG_RE.test(slug) && slug.length <= L.slug.max ? await loadLiveForm(c.var.db, slug) : null;
    if (!form) return noForm(c);
    return c.json({form: {slug: form.slug, title: form.title, intro: form.intro, questions: form.questions} satisfies PublicForm});
  })
  .post('/', startBody, withDb, async c => start(c, c.var.db, c.req.valid('json')))
  .post('/carry', carryBody, withDb, async c => carry(c, c.var.db, c.req.valid('json')));
