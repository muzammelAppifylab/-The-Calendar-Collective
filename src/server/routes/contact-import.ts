import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {IMPORT_LIMITS as I, type ImportPart} from '../../lib/contact-import';
import {CONTACT_LIMITS as L} from '../../lib/contacts';
import {audit} from '../../platform/auth';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {importPart} from '../contact-import';
import {PERMISSIONS} from '../permissions';
import {loadFields} from './contact-setup';

/**
 * Importing people from a CSV file (docs/API.md; the work: src/server/contact-import.ts).
 *
 *   POST /site-api/contacts/import/check   {header, rows, listId?} → what it would do; nothing is saved
 *   POST /site-api/contacts/import         the same body → doing it
 *
 * `site:booking:manage` only, never `_own`: somebody nobody has booked with is only seen by staff who see everybody.
 * The browser sends the file in parts (at most 200 lines, a request is 64 KB), one after the other; every part is
 * checked here, whatever the browser made of the file. Safe to repeat: a part saved twice changes nothing the second
 * time. An imported person did NOT agree to marketing email: nothing here stores a yes, and the screen says so.
 */

/** Shape only: what is in the cells is checked line by line, so one bad line never stops the rest. */
const partBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const strings = (x: unknown, max: number): x is string[] => Array.isArray(x) && x.length <= max && x.every(s => typeof s === 'string' && s.length <= L.fieldValue + 1);
  const rows = Array.isArray(v.rows) ? v.rows : [];
  const ok =
    strings(v.header, I.columns) &&
    rows.length > 0 &&
    rows.length <= I.partRows &&
    rows.every(r => r && typeof r === 'object' && Number.isSafeInteger((r as {line?: unknown}).line) && strings((r as {cells?: unknown}).cells, I.columns));
  const listId = v.listId === undefined || v.listId === null ? null : typeof v.listId === 'number' && Number.isSafeInteger(v.listId) && v.listId > 0 && v.listId < 1e9 ? v.listId : 0;
  if (!ok || listId === 0) return c.json(problem('invalid_input', 'This file can’t be read. Save it as CSV and try again.'), 422);
  return {part: {header: v.header, rows} as ImportPart, listId};
});

const guards = [partBody, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE), withDb] as const;

const run = (save: boolean) =>
  new Hono().post('/', ...guards, async c => {
    const {part, listId} = c.req.valid('json');
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const [fields, list] = await Promise.all([loadFields(db), listId ? db.contactList.findUnique({where: {id: listId}, select: {id: true}}) : null]);
    if (listId && !list) return c.json(problem('not_found', 'That list is gone. Reload the page.'), 404);
    const outcome = await importPart(db, part, fields, {save, listId, me});
    if (outcome === 'full') return c.json(problem('too_many', `You can keep at most ${L.saved.toLocaleString('en')} people.`), 409);
    if ('error' in outcome) return c.json(problem('invalid_input', outcome.error), 422);
    if (save && outcome.added + outcome.updated) {
      await audit(db, {actorUserId: me, action: 'contacts_imported', meta: {added: outcome.added, updated: outcome.updated, skipped: outcome.skipped.length}});
    }
    c.header('Cache-Control', 'private, no-store');
    return c.json(outcome);
  });

export const contactImportRoutes = new Hono().route('/import/check', run(false)).route('/import', run(true));
