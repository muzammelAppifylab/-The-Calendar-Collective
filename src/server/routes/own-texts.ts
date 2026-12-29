import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {AUTOMATION_LIMITS, isReadyText} from '../../lib/automations';
import {BOOKING_LIMITS as L, isChoiceKind, type QuestionKind} from '../../lib/booking';
import {isLang, offered} from '../../lib/i18n/languages';
import {choiceKey, mergeTexts, type OwnTexts, ownText, textsOf, TOO_MUCH} from '../../lib/own-texts';
import type {TextsToWrite, TextToWrite} from '../../lib/untranslated';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {PERMISSIONS} from '../permissions';
import {requireReadOr} from '../read-access';
import {clearAppointmentCaches, questionTexts, SERVICE_TEXT_RULES, tooManyTexts} from './appointments';
import {loadBookingSettings} from './booking-settings';

/**
 * "Texts not translated yet" (Booking settings › Languages for clients): what the owner wrote for clients and nobody wrote
 * in another language, in one list instead of over many forms. docs/API.md.
 *
 *   GET /site-api/own-texts/:language        the live services' texts, their questions and choices, and the clients' emails
 *   PUT /site-api/own-texts/questions/:id    {texts}: a question's, each field sent in every language
 *
 * A service's own texts and an email's are saved where they always were (`PATCH /appointments/manage/:id`,
 * `PATCH /automations/:id`); a question's could only be saved with the whole service. For whoever looks after every
 * service; the demo reads. A template and its copies are left out: their texts are written in the template.
 */
const idOf = (value: string) => (/^\d{1,9}$/.test(value) && Number(value) > 0 ? Number(value) : undefined);
const SERVICES = 100;
const ITEMS = 100;
const LABELS: Record<keyof typeof SERVICE_TEXT_RULES, string> = {
  title: 'Title',
  description: 'Description',
  policyText: 'Your cancellation policy',
  pausedText: 'While bookings are paused',
  calendarTitle: 'Calendar entry title',
  calendarText: 'Calendar entry text',
  matchText: 'When no host fits their answer',
};
const SERVICE_FIELDS = Object.keys(SERVICE_TEXT_RULES) as (keyof typeof SERVICE_TEXT_RULES)[];

const textsBody = validator('json', (value, c) => {
  const texts = (value as {texts?: unknown} | null)?.texts;
  if (!texts || typeof texts !== 'object' || Array.isArray(texts)) return c.json(problem('invalid_input', 'Send the texts by field and language.'), 422);
  return {texts};
});

export const ownTextRoutes = new Hono()
  .get('/:language', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE), withDb, async c => {
    const language = c.req.param('language');
    const db = c.var.db;
    const [main, ...others] = offered(await loadBookingSettings(db));
    if (!isLang(language) || !others.includes(language)) return c.json(problem('not_found', `Clients don’t read ${language === main ? 'a translation of your main language' : 'this language'} here.`), 404);
    const [services, rules] = await Promise.all([
      db.appointment.findMany({
        where: {status: 'LIVE', isTemplate: false, templateId: null},
        select: {
          id: true,
          title: true,
          description: true,
          policyText: true,
          pausedText: true,
          calendarTitle: true,
          calendarText: true,
          matchText: true,
          texts: true,
          questions: {select: {id: true, label: true, kind: true, choices: true, texts: true}, orderBy: {position: 'asc'}, take: L.questions},
        },
        orderBy: [{position: 'asc'}, {id: 'asc'}],
        take: SERVICES,
      }),
      db.notificationRule.findMany({
        where: {recipient: 'guest', active: true, askRating: false, OR: [{appointmentId: null}, {appointment: {status: 'LIVE', isTemplate: false, templateId: null}}]},
        select: {id: true, subject: true, body: true, texts: true, appointment: {select: {title: true}}},
        orderBy: [{appointmentId: {sort: 'asc', nulls: 'first'}}, {position: 'asc'}, {id: 'asc'}],
        take: 200,
      }),
    ]);
    const items: TextToWrite[] = [];
    const add = (item: Omit<TextToWrite, 'long' | 'written'> & {long?: boolean}, texts: unknown) => {
      if (!item.text.trim() || ownText(texts, item.field, language)) return;
      items.push({...item, long: Boolean(item.long), written: textsOf(texts, [item.field]).texts?.[item.field] ?? {}});
    };
    for (const s of services) {
      for (const field of SERVICE_FIELDS) {
        const rule = SERVICE_TEXT_RULES[field];
        add({kind: 'service', id: s.id, service: s.title, field, label: LABELS[field], text: s[field], max: rule.max, long: 'long' in rule}, s.texts);
      }
      for (const q of s.questions) {
        add({kind: 'question', id: q.id, service: s.title, field: 'label', label: 'Question', text: q.label, max: L.questionLabel}, q.texts);
        const choices = isChoiceKind(q.kind as QuestionKind) && Array.isArray(q.choices) ? (q.choices as string[]) : [];
        for (const choice of choices) add({kind: 'question', id: q.id, service: s.title, field: choiceKey(choice), label: `A choice of “${q.label}”`, text: choice, max: L.optionLength}, q.texts);
      }
    }
    for (const r of rules) {
      const at = {kind: 'email' as const, id: r.id, service: r.appointment?.title ?? null};
      // Our own words are translated already.
      if (!isReadyText('subject', r.subject)) add({...at, field: 'subject', label: 'Email subject', text: r.subject, max: AUTOMATION_LIMITS.subject}, r.texts);
      if (!isReadyText('body', r.body)) add({...at, field: 'body', label: 'Email', text: r.body, max: AUTOMATION_LIMITS.body, long: true}, r.texts);
    }
    c.header('Cache-Control', 'private, no-store');
    return c.json({language, items: items.slice(0, ITEMS), more: items.length > ITEMS} satisfies TextsToWrite);
  })

  .put('/questions/:id', textsBody, withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE), withDb, async c => {
    const id = idOf(c.req.param('id'));
    const db = c.var.db;
    const found = id ? await db.inviteeQuestion.findFirst({where: {id, appointment: {isTemplate: false, templateId: null}}, select: {appointmentId: true}}) : null;
    if (!found) return c.json(problem('not_found', 'No such question.'), 404);
    const wrong = await db.$transaction(async tx => {
      // The row a save of the whole service locks too: neither undoes the other.
      await tx.$queryRaw`SELECT 1 FROM "appointments" WHERE "id" = ${found.appointmentId} FOR NO KEY UPDATE`;
      const service = await tx.appointment.findUnique({where: {id: found.appointmentId}, select: {texts: true, questions: {select: {id: true, choices: true, texts: true}, take: L.questions}}});
      const question = service?.questions.find(q => q.id === id);
      if (!service || !question) return 'No such question.';
      const parsed = questionTexts(c.req.valid('json').texts, Array.isArray(question.choices) ? (question.choices as string[]) : []);
      if ('error' in parsed) return parsed.error;
      const texts: OwnTexts = mergeTexts(question.texts, parsed.texts);
      if (tooManyTexts(service.texts, service.questions.map(q => (q.id === id ? {texts} : q)))) return TOO_MUCH;
      await tx.inviteeQuestion.update({where: {id}, data: {texts}, select: {id: true}});
      return null;
    });
    if (wrong) return c.json(problem('invalid_input', wrong), 422);
    await clearAppointmentCaches(db, {id: found.appointmentId});
    return c.json({ok: true});
  });
