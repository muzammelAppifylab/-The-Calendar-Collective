/**
 * What an automation does to the client's contact instead of sending a message (`notification_rules.action`). Shared by the
 * Site API (`src/server/routes/automations.ts`, `src/server/contact-actions.ts`) and the dashboard. Browser-safe.
 */
import {cleanLine, CONTACT_LIMITS, type NamedItem} from './contacts';

export type ContactAction =
  | {kind: 'list_add'; listId: number}
  | {kind: 'list_remove'; listId: number}
  /** Under the host's own "To do", `days` after the automation runs. */
  /** `byEmail`: when it is due, also to the host's own address. */
  | {kind: 'reminder'; days: number; text: string; byEmail?: true}
  | {kind: 'deal'; stageId: number};
export type ContactActionKind = ContactAction['kind'];

export const CONTACT_ACTION_LABELS: Record<ContactActionKind, string> = {
  list_add: 'Add them to a list',
  list_remove: 'Take them off a list',
  reminder: 'Add a reminder for the host',
  deal: 'Move their deal to a stage',
};
export const CONTACT_ACTION_KINDS = Object.keys(CONTACT_ACTION_LABELS) as ContactActionKind[];

/** A reminder is due at most a year later. */
export const ACTION_DAYS_MAX = 365;

const idOf = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < 1e9 ? value : null);

/** The action as it is stored, or what is wrong, by field. Pure. */
export function parseContactAction(raw: unknown): {action: ContactAction} | {fields: Record<string, string>} {
  const v = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  switch (v.kind) {
    case 'list_add':
    case 'list_remove': {
      const listId = idOf(v.listId);
      return listId ? {action: {kind: v.kind, listId}} : {fields: {listId: 'Choose a list.'}};
    }
    case 'reminder': {
      const fields: Record<string, string> = {};
      const text = cleanLine(v.text);
      if (!text) fields.text = 'Write what to remember.';
      else if (text.length > CONTACT_LIMITS.reminder) fields.text = `Keep it to ${CONTACT_LIMITS.reminder} characters.`;
      const days = typeof v.days === 'number' && Number.isSafeInteger(v.days) && v.days >= 0 && v.days <= ACTION_DAYS_MAX ? v.days : null;
      if (days === null) fields.days = `Give 0 to ${ACTION_DAYS_MAX} days.`;
      if (v.byEmail !== undefined && typeof v.byEmail !== 'boolean') fields.byEmail = 'Choose on or off.';
      return days === null || Object.keys(fields).length ? {fields} : {action: {kind: 'reminder', days, text, ...(v.byEmail ? {byEmail: true as const} : {})}};
    }
    case 'deal': {
      const stageId = idOf(v.stageId);
      return stageId ? {action: {kind: 'deal', stageId}} : {fields: {stageId: 'Choose a stage.'}};
    }
    default:
      return {fields: {action: 'Choose what to change.'}};
  }
}

/** Why it does nothing now, or null: it works, or it isn't known here (`setup` left out). */
export function whyNothing(action: ContactAction, setup: {lists: readonly NamedItem[]; deals: {on: boolean; stages: readonly NamedItem[]}} | undefined): string | null {
  if (!setup || action.kind === 'reminder') return null;
  if (action.kind !== 'deal') return setup.lists.some(l => l.id === action.listId) ? null : 'the list is gone';
  if (!setup.deals.on) return 'deals are off';
  return setup.deals.stages.some(s => s.id === action.stageId) ? null : 'the stage is gone';
}

/** `Add to the list “VIP”`. Null `lists` or `stages`: not known here (still loading, or not for this viewer). */
export function describeContactAction(action: ContactAction, names: {lists: readonly NamedItem[] | null; stages: readonly NamedItem[] | null}): string {
  const named = (items: readonly NamedItem[] | null, id: number, what: string) => {
    const found = items?.find(x => x.id === id);
    return found ? `the ${what} “${found.name}”` : items ? `a ${what} that is gone` : `a ${what}`;
  };
  switch (action.kind) {
    case 'list_add':
      return `Add to ${named(names.lists, action.listId, 'list')}`;
    case 'list_remove':
      return `Take off ${named(names.lists, action.listId, 'list')}`;
    case 'reminder':
      return `Remind the host ${action.days ? `${action.days} day${action.days === 1 ? '' : 's'} later` : 'right away'}${action.byEmail ? ', by email too' : ''}: ${action.text}`;
    case 'deal':
      return `Move their deal to ${named(names.stages, action.stageId, 'stage')}`;
  }
}
