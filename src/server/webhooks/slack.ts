import {eventMask} from '../../lib/webhooks';
import {config} from '../../platform/config';
import type {Loaded} from '../booking-notices';
import {hostNameFor, joinNames} from '../owner-address';
import type {WebhookMark, WebhookPlan} from './deliver';

/**
 * Notices in the owner's Slack: "New booking: Haircut, Tuesday 29 December 10:00, with Sam". One line per booked, moved or
 * cancelled booking, queued and sent as a webhook is (`deliver.ts`). Never who booked, their address or their number.
 *
 * The link Slack gives ("incoming webhook") lets anybody who has it write in the channel: it is a secret, so it is read from the
 * app's Secrets page (docs/agent/security.md › Calling other services) and never stored, shown or logged here.
 */

/** The site secret's name (the app's Secrets page). */
export const SLACK_SECRET = 'SLACK_WEBHOOK_URL';

/** The events Slack hears of. */
export const SLACK_EVENTS = eventMask(['booking.created', 'booking.rescheduled', 'booking.cancelled']);

/** `https://hooks.slack.com/services/T…/B…/…`, and nothing else: whatever is pasted, only Slack is ever called. */
const LINK = /^https:\/\/hooks\.slack\.com\/[A-Za-z0-9_/-]{10,300}$/;

export function slackLink(): {state: 'ready'; url: string} | {state: 'missing' | 'invalid'} {
  const raw = config.ownerSecret(SLACK_SECRET)?.trim();
  if (!raw) return {state: 'missing'};
  return LINK.test(raw) ? {state: 'ready', url: raw} : {state: 'invalid'};
}

/** What Slack reads as its own signs (a link, `<!channel>`), written as plain text. */
const plain = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** `Tuesday 29 December 10:00`, on the service's own clock. */
function day(ms: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone}).formatToParts(new Date(ms));
  const of = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value ?? '';
  return `${of('weekday')} ${of('day')} ${of('month')} ${of('hour')}:${of('minute')}`;
}

/** The message, or null when there is nothing new to tell the team. `mark`: what was announced before. Pure. */
export function slackBody(loaded: Loaded, plan: Pick<WebhookPlan, 'event' | 'previous'>, mark: WebhookMark | null): string | null {
  const {booking: b, hosts} = loaded;
  const startMs = b.startsAt.getTime();
  const at = day(startMs, b.appointment.timezone);
  const names = joinNames(hosts.flatMap(h => hostNameFor(h.name) ?? []));
  const line = (what: string, when: string) => JSON.stringify({text: plain(`${what}: ${b.appointment.title}, ${when}${names ? `, with ${names}` : ''}`)});
  if (plan.event === 'booking.cancelled') return line('Cancelled', at);
  if (plan.event === 'booking.rescheduled') return line('Moved', plan.previous && plan.previous.startMs !== startMs ? `from ${day(plan.previous.startMs, b.appointment.timezone)} to ${at}` : `to ${at}`);
  if (plan.event !== 'booking.created') return null;
  // A no-show that was put right is not a new booking.
  if (mark?.kind === 'no_show') return null;
  // Booked before Slack was on: only a move is news.
  if (!mark && b.confirmationSentAt) return b.lastNotice?.endsWith(`:${startMs}`) || !b.rescheduledAt ? null : line('Moved', `to ${at}`);
  return line('New booking', at);
}
