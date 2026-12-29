import type {AuditRow} from '../lib/types';
import type {IconName} from './ui';

type Tone = 'brand' | 'warning' | 'danger' | undefined;

/** One event in words: who (bold), what they did, and the icon tile for its kind. */
type Line = {
  who: string | null;
  what: string;
  icon: IconName;
  tone?: Tone;
  detail?: string;
};

/**
 * The actions the server writes (`grep -rn "audit(" src`). An action not
 * listed here still shows, as its own words ("something happened").
 */
export function describe(event: AuditRow): Line {
  const who = event.actor?.name ?? 'Someone';
  const [kind, id] = event.target ? splitTarget(event.target) : [null, null];
  const onSelf = kind === 'user' && event.actor !== null && String(event.actor.id) === id;
  const user =
    kind === 'user' && id ? (onSelf ? 'themselves' : (event.targetName ?? `user #${id}`)) : 'someone';
  const role = kind === 'role' && id ? `the “${id}” role` : 'a role';
  const meta = event.meta ?? {};
  const many = `${typeof meta.bookings === 'number' ? meta.bookings : 'several'} booking${meta.bookings === 1 ? '' : 's'}`;

  const services = `${typeof meta.services === 'number' ? meta.services : 'several'} appointment${meta.services === 1 ? '' : 's'}`;
  const named = typeof meta.name === 'string' ? `, “${meta.name}”` : '';
  const files = meta.kind === 'contacts' ? 'contacts' : meta.kind === 'tickets' ? 'tickets' : 'bookings';
  const rowsText = typeof meta.rows === 'number' ? `${meta.rows.toLocaleString()} ${meta.rows === 1 ? 'line' : 'lines'}` : undefined;

  switch (event.action) {
    case 'user_registered':
    case 'registered':
      return {who, what: 'signed up', icon: 'user-plus', tone: 'brand'};
    case 'signed_in_with_code':
      return {who, what: 'signed in with an emailed code', icon: 'user'};
    case 'owner_signed_in':
      return {who, what: 'signed in from the platform as the owner', icon: 'user'};
    case 'logout_all':
      return {who, what: 'signed out on every device', icon: 'log-out'};
    case 'device_signed_out':
      return {who, what: 'signed out one of their devices', icon: 'log-out'};
    case 'email_verified':
      return {who, what: 'confirmed their email', icon: 'mail'};
    case 'email_change_requested':
      return {who, what: 'asked to change their email', icon: 'mail'};
    case 'email_changed':
      return {who, what: 'changed their email', icon: 'mail'};
    case 'password_changed':
      return {who, what: 'changed their password', icon: 'lock'};
    case 'password_reset':
      return {who, what: 'reset their password', icon: 'lock'};
    case 'password_reset_requested':
      return {who: null, what: `A password reset was asked for ${user}`, icon: 'lock'};
    case 'two_factor_enabled':
      return {who, what: 'turned on two-step sign-in', icon: 'key', tone: 'brand'};
    case 'two_factor_disabled':
      return {who, what: 'turned off two-step sign-in', icon: 'key', tone: 'warning'};
    case 'owner_link_two_factor':
      return {
        who,
        what: 'signed in from the platform with two-step sign-in',
        icon: 'key',
      };
    case 'recovery_codes_renewed':
      return {who, what: 'made new recovery codes', icon: 'key'};
    case 'recovery_code_used':
      return {who, what: 'signed in with a recovery code', icon: 'key', tone: 'warning'};
    case 'user_two_factor_disabled':
      return {
        who,
        what: `turned off two-step sign-in for ${user}`,
        icon: 'key',
        tone: 'warning',
      };
    case 'refresh_reuse_detected':
      return {
        who: null,
        what: `A reused sign-in token was refused, so ${user} was signed out`,
        icon: 'alert',
        tone: 'warning',
      };
    case 'user_sessions_revoked':
      return {who, what: `signed ${user} out everywhere`, icon: 'log-out'};
    case 'user_roles_changed':
      return {
        who,
        what: onSelf ? 'changed their own roles' : `changed the roles of ${user}`,
        icon: 'shield',
        detail: roleChanges(meta),
      };
    case 'role_created':
      return {who, what: `created ${role}`, icon: 'shield'};
    case 'role_updated':
      return {who, what: `edited ${role}`, icon: 'shield'};
    case 'role_deleted':
      return {who, what: `deleted ${role}`, icon: 'trash', tone: 'danger'};
    case 'owner_claimed':
      return {who, what: 'became the owner', icon: 'shield', tone: 'brand'};
    case 'owner_transferred':
      return {who, what: `took the owner seat from ${user}`, icon: 'shield'};
    case 'owner_removed':
      return {
        who: null,
        what: `The owner role was taken from ${user}`,
        icon: 'shield',
        tone: 'warning',
      };
    case 'user_suspended':
      return {who, what: `suspended ${user}`, icon: 'ban', tone: 'danger'};
    case 'user_reactivated':
      return {who, what: `reactivated ${user}`, icon: 'user'};
    case 'account_deleted':
      return {
        who: null,
        what: `The account of ${user} was deleted`,
        icon: 'trash',
        tone: 'danger',
      };
    case 'appointment_created':
      return {who, what: `created appointment #${id}`, icon: 'calendar', tone: 'brand'};
    case 'appointment_type_changed':
      return {who, what: `changed the type of appointment #${id}`, icon: 'calendar', detail: meta.type === 'MAGIC_SLOT' ? 'Now a Magic Slot' : meta.type === 'STANDARD' ? 'Now a standard appointment' : undefined};
    case 'appointment_deleted':
      return {who, what: `deleted appointment #${id}`, icon: 'trash', tone: 'danger'};
    case 'appointment_paused':
      return {who, what: `paused bookings of appointment #${id}`, icon: 'calendar'};
    case 'appointment_resumed':
      return {who, what: `opened bookings of appointment #${id} again`, icon: 'calendar'};
    case 'appointments_publish':
      return {who, what: `published ${services} at once`, icon: 'calendar'};
    case 'appointments_draft':
      return {who, what: `moved ${services} to drafts at once`, icon: 'calendar'};
    case 'appointments_pause':
      return {who, what: `paused bookings of ${services} at once`, icon: 'calendar'};
    case 'appointments_resume':
      return {who, what: `opened bookings of ${services} again at once`, icon: 'calendar'};
    case 'appointments_delete':
      return {who, what: `deleted ${services} at once`, icon: 'trash', tone: 'danger'};
    case 'automation_created':
      return {who, what: `added booking email #${id}`, icon: 'mail', tone: 'brand'};
    case 'automation_on':
      return {who, what: `turned on booking email #${id}`, icon: 'mail'};
    case 'automation_off':
      return {who, what: `turned off booking email #${id}`, icon: 'mail'};
    case 'built_in_email_on':
    case 'built_in_email_off':
      return {who, what: `turned ${event.action === 'built_in_email_on' ? 'on' : 'off'} the client’s “${id === 'no_show' ? 'We missed you' : 'Cancelled'}” email for every service`, icon: 'mail'};
    case 'notice_address_added':
      return {who, what: 'added a fixed address for booking emails', icon: 'mail', tone: 'brand'};
    case 'notice_address_removed':
      return {who, what: 'removed a fixed address for booking emails', icon: 'mail'};
    case 'automation_deleted':
      return {who, what: `deleted booking email #${id}`, icon: 'trash', tone: 'danger'};
    case 'one_off_link_created':
      return {who, what: `made a link for one client for appointment #${typeof meta.appointmentId === 'number' ? meta.appointmentId : '?'}`, icon: 'link', tone: 'brand'};
    case 'one_off_link_revoked':
      return {who, what: `revoked the link for one client #${id}`, icon: 'link', tone: 'warning'};
    case 'webhook_created':
      return {who, what: `added webhook #${id}`, icon: 'link', tone: 'brand', detail: meta.client === true ? 'With the clients’ details' : undefined};
    case 'webhook_updated':
      return {who, what: `changed webhook #${id}`, icon: 'link'};
    case 'webhook_on':
      return {who, what: `turned on webhook #${id}`, icon: 'link'};
    case 'webhook_off':
      return {who, what: `turned off webhook #${id}`, icon: 'link', tone: 'warning'};
    case 'webhook_secret_rotated':
      return {who, what: `made a new secret for webhook #${id}`, icon: 'key'};
    case 'webhook_deleted':
      return {who, what: `deleted webhook #${id}`, icon: 'trash', tone: 'danger'};
    case 'webhook_tested':
      return {who, what: `sent a test to webhook #${id}`, icon: 'code', detail: meta.ok === true ? 'Delivered' : meta.ok === false ? 'Not delivered' : undefined};
    case 'webhook_sent_again':
      return {who, what: `sent a message to webhook #${id} again`, icon: 'code', detail: meta.ok === true ? 'Delivered' : meta.ok === false ? 'Not delivered' : undefined};
    case 'slack_on':
      return {who, what: 'turned on the Slack messages', icon: 'link'};
    case 'slack_off':
      return {who, what: 'turned off the Slack messages', icon: 'link', tone: 'warning'};
    case 'slack_tested':
      return {who, what: 'sent a test to Slack', icon: 'code', detail: meta.ok === true ? 'Delivered' : meta.ok === false ? 'Not delivered' : undefined};
    case 'texts_on':
      return {who, what: 'turned text reminders on', icon: 'check-circle'};
    case 'texts_off':
      return {who, what: 'turned text reminders off', icon: 'x', tone: 'warning'};
    case 'booking_settings_changed':
      return {who, what: 'changed the booking settings', icon: 'settings'};
    case 'calendar_connected':
      return {who, what: meta.kind === 'LINK' ? 'connected a calendar link' : 'connected a Google calendar', icon: 'calendar'};
    case 'calendar_disconnected':
      return {who, what: meta.kind === 'LINK' ? 'disconnected a calendar link' : 'disconnected a Google calendar', icon: 'calendar', tone: 'warning'};
    case 'calendar_changed':
      return {who, what: 'changed how a calendar is used', icon: 'calendar'};
    case 'calendar_cancel_stopped':
      return {who, what: 'had many calendar entries disappear at once', icon: 'calendar', tone: 'warning', detail: `${Number(meta.missing ?? 0)} entries. No booking was cancelled.`};
    case 'schedule_holidays_added':
      return {who, what: `added public holidays to schedule #${id}`, icon: 'calendar', detail: `${Number(meta.added ?? 0)} days off`};
    case 'limit_group_created':
    case 'limit_group_changed':
    case 'limit_group_deleted':
      return {who, what: `${event.action === 'limit_group_created' ? 'added' : event.action === 'limit_group_changed' ? 'changed' : 'removed'} a limit over several services`, icon: 'clock'};
    case 'booking_made':
      return {who, what: `booked #${id} for a client`, icon: 'calendar-check'};
    case 'booking_approved':
      return {who, what: `approved request #${id}`, icon: 'check-circle'};
    case 'booking_declined':
      return {who, what: `declined request #${id}`, icon: 'x', tone: 'warning'};
    case 'client_blocked':
      return {who, what: id ? `blocked the client of booking #${id}` : 'blocked somebody from booking', icon: 'ban', tone: 'warning'};
    case 'client_unblocked':
      return {who, what: 'let a blocked person book again', icon: 'check-circle'};
    case 'booking_moved':
      return {who, what: `moved booking #${id} to another time`, icon: 'calendar'};
    case 'booking_handed_over':
      return {who, what: `handed booking #${id} to another host`, icon: 'users'};
    case 'booking_cancelled':
      return {who, what: `cancelled booking #${id}`, icon: 'x', tone: 'warning'};
    case 'booking_no_show':
      return {who, what: `marked booking #${id} as a no-show`, icon: 'user-x', tone: 'warning'};
    case 'booking_note_saved':
      return {who, what: meta.length === 0 ? `cleared the note on booking #${id}` : `wrote a note on booking #${id}`, icon: 'pencil'};
    case 'booking_refunded':
      return {who, what: `marked booking #${id} as refunded`, icon: 'credit-card'};
    case 'booking_paid':
      return {who, what: `marked booking #${id} as paid at the location`, icon: 'credit-card'};
    case 'booking_not_paid':
      return {who, what: `took back that booking #${id} was paid`, icon: 'credit-card'};
    case 'pay_link_created':
      return {who, what: `made payment link #${id}`, icon: 'link'};
    case 'pay_link_stopped':
      return {who, what: `stopped payment link #${id}`, icon: 'x', tone: 'warning'};
    case 'pay_link_opened':
      return {who, what: `turned payment link #${id} on again`, icon: 'link'};
    case 'pay_link_sent':
      return {who, what: `emailed payment link #${id} to its client`, icon: 'mail'};
    case 'package_created':
      return {who, what: `made package #${id}`, icon: 'plus'};
    case 'package_edited':
      return {who, what: `changed package #${id}`, icon: 'pencil'};
    case 'package_corrected':
      return {who, what: `corrected the visits of a client’s package (#${id})`, icon: 'pencil'};
    case 'coupon_created':
      return {who, what: `made coupon #${id}`, icon: 'plus'};
    case 'coupon_stopped':
      return {who, what: `stopped coupon #${id}`, icon: 'x', tone: 'warning'};
    case 'sale_refunded':
      return {who, what: `marked payment #${id} as refunded`, icon: 'credit-card'};
    case 'booking_email_changed':
      return {who, what: `changed the client’s email on booking #${id}`, icon: 'mail'};
    case 'booking_attended':
      return {who, what: `undid the no-show on booking #${id}`, icon: 'check-circle'};
    case 'booking_message_sent':
      return {who, what: `emailed the client of booking #${id}`, icon: 'mail'};
    case 'booking_move_asked':
      return {who, what: `asked the client of booking #${id} to choose a new time`, icon: 'calendar'};
    case 'booking_guests_changed':
      return {who, what: `changed the guests of booking #${id}`, icon: 'users'};
    case 'booking_guest_no_show':
      return {who, what: `marked that a guest of booking #${id} didn’t come`, icon: 'user-x'};
    case 'booking_guest_came':
      return {who, what: `took back that a guest of booking #${id} didn’t come`, icon: 'users'};
    case 'booking_host_no_show':
      return {who, what: `marked that the host of booking #${id} didn’t come`, icon: 'user-x'};
    case 'booking_host_came':
      return {who, what: `took back that the host of booking #${id} didn’t come`, icon: 'users'};
    case 'bookings_cancel':
      return {who, what: `cancelled ${many} at once`, icon: 'x'};
    case 'bookings_no_show':
      return {who, what: `marked ${many} as no-shows at once`, icon: 'user-x'};
    case 'bookings_approve':
      return {who, what: `approved ${many} at once`, icon: 'check'};
    case 'bookings_decline':
      return {who, what: `declined ${many} at once`, icon: 'x'};
    case 'booking_place_changed':
      return {who, what: `changed where booking #${id} meets`, icon: 'pencil'};
    case 'booking_places_changed':
      return {who, what: `moved the bookings of service #${id} to its new address, number or link`, icon: 'pencil'};
    case 'booking_recording_saved':
      return {who, what: `saved the recording of booking #${id}`, icon: 'video'};
    case 'booking_session_cancelled':
      return {who, what: `cancelled the whole group session of booking #${id}`, icon: 'x', tone: 'warning'};
    case 'booking_set_cancelled':
      return {who, what: `cancelled what was left of the bookings made with #${id}`, icon: 'x', tone: 'warning'};
    case 'booking_link_resent':
      return {who, what: `sent the client the link to booking #${id} again`, icon: 'mail'};
    case 'contact_erased':
      return {who, what: 'erased a client’s details', icon: 'trash', tone: 'warning', detail: typeof meta.bookings === 'number' ? `${meta.bookings} booking${meta.bookings === 1 ? '' : 's'}` : undefined};
    case 'contact_added':
      return {who, what: `added contact #${id}`, icon: 'user-plus'};
    case 'contact_edited':
      return {who, what: `edited contact #${id}`, icon: 'pencil'};
    case 'contact_listed':
      if (typeof meta.people === 'number') return {who, what: `put ${meta.people === 1 ? '1 contact' : `${meta.people} contacts`} on a list`, icon: 'list'};
      return {who, what: `${meta.on ? 'put' : 'took'} contact #${id} ${meta.on ? 'on' : 'off'} a list`, icon: 'list'};
    case 'contact_note_added':
      return {who, what: `wrote a note about contact #${id}`, icon: 'pencil'};
    case 'contact_note_deleted':
      return {who, what: `deleted a note about contact #${id}`, icon: 'trash'};
    case 'contacts_imported':
      return {who, what: 'imported contacts', icon: 'download', detail: `${Number(meta.added ?? 0)} new, ${Number(meta.updated ?? 0)} updated`};
    case 'contact_setup_changed':
      return {who, what: meta.part === 'deals' ? `turned deals ${meta.on ? 'on' : 'off'}` : `changed the contact ${meta.part === 'fields' ? 'fields' : meta.part === 'lists' ? 'lists' : 'deal stages'}`, icon: 'settings'};
    case 'deal_added':
      return {who, what: `added deal #${id}`, icon: 'briefcase'};
    case 'deal_edited':
      return {who, what: `edited deal #${id}`, icon: 'pencil'};
    case 'deal_moved':
      return {who, what: `moved deal #${id} to another stage`, icon: 'briefcase'};
    case 'contacts_emailed':
      return {who, what: `emailed ${meta.people === 1 ? '1 contact' : `${Number(meta.people ?? 0).toLocaleString()} contacts`}`, icon: 'mail', tone: 'brand'};
    case 'contact_message_saved':
      return {who, what: `saved automatic email #${id} to contacts`, icon: 'mail'};
    case 'contact_message_deleted':
      return {who, what: `deleted automatic email #${id} to contacts`, icon: 'trash'};
    case 'contact_news_stopped':
      return {who, what: 'stopped news emails to a contact who asked for it', icon: 'mail'};
    case 'deal_deleted':
      return {who, what: `deleted deal #${id}`, icon: 'trash'};
    case 'signed_in_with_password':
      return {who, what: 'signed in', icon: 'user'};
    case 'sign_in_failed':
      return {who: null, what: `A sign-in failed for ${user}`, icon: 'lock', tone: 'warning'};
    case 'email_change_cancelled':
      return {who, what: 'cancelled the change of their email', icon: 'mail'};
    case 'host_profile_changed':
      return {who, what: `changed the page of ${user}`, icon: 'user'};
    case 'group_created':
      return {who, what: `made team #${id}`, icon: 'users'};
    case 'group_changed':
      return {who, what: `changed team #${id}`, icon: 'users'};
    case 'group_deleted':
      return {who, what: `deleted team #${id}`, icon: 'trash'};
    case 'host_tag_created':
      return {who, what: `added a skill or language${named}`, icon: 'user'};
    case 'host_tag_changed':
      return {who, what: `changed a skill or language${named}`, icon: 'user'};
    case 'host_tag_deleted':
      return {who, what: 'deleted a skill or language', icon: 'trash'};
    case 'appointment_pool_changed':
      return {who, what: `changed the hosts of appointment #${id}`, icon: 'users'};
    case 'appointment_match_changed':
      return {who, what: `${meta.on ? 'turned on' : 'turned off'} matching clients to hosts for appointment #${id}`, icon: 'users'};
    case 'template_shared':
      return {who, what: `shared template #${id} with hosts`, icon: 'copy'};
    case 'template_changed':
      return {who, what: `changed template #${id} and its copies`, icon: 'copy'};
    case 'template_deleted':
      return {who, what: `deleted template #${id}`, icon: 'trash'};
    case 'schedule_created':
      return {who, what: `made schedule #${id}`, icon: 'clock'};
    case 'schedule_deleted':
      return {who, what: `deleted schedule #${id}`, icon: 'trash'};
    case 'host_limits_changed':
      return {who, what: `changed how much ${user} can be booked`, icon: 'clock'};
    case 'translation_changed':
      return {who, what: `changed the ${typeof meta.language === 'string' ? `${meta.language} ` : ''}words clients read`, icon: 'pencil'};
    case 'routing_form_created':
      return {who, what: `made form #${id}`, icon: 'list'};
    case 'routing_form_changed':
      return {who, what: `changed form #${id}`, icon: 'list'};
    case 'routing_form_deleted':
      return {who, what: `deleted form #${id}`, icon: 'trash'};
    case 'connect_answered':
      return {who, what: `answered a client who wanted to talk now (booking #${id})`, icon: 'video'};
    case 'waiting_removed':
      return {who, what: `took somebody off the waiting list of appointment #${id}`, icon: 'x'};
    case 'room_started':
      return {who, what: 'started a meeting room', icon: 'video'};
    case 'room_ended':
      return {who, what: 'ended a meeting room', icon: 'video'};
    case 'poll_created':
      return {who, what: `made poll #${id}`, icon: 'calendar'};
    case 'poll_closed':
      return {who, what: `closed poll #${id}`, icon: 'calendar'};
    case 'poll_opened':
      return {who, what: `opened poll #${id} again`, icon: 'calendar'};
    case 'poll_chosen':
      return meta.auto === true ? {who: null, what: `The best time of poll #${id} was booked by itself`, icon: 'calendar-check'} : {who, what: `chose the time of poll #${id}`, icon: 'calendar-check'};
    case 'poll_answer_removed':
      return {who, what: `removed an answer from poll #${id}`, icon: 'x'};
    case 'poll_deleted':
      return {who, what: `deleted poll #${id}`, icon: 'trash'};
    case 'event_created':
      return {who, what: `made event #${id}`, icon: 'calendar'};
    case 'event_changed':
      return {who, what: `changed event #${id}`, icon: 'calendar'};
    case 'event_cancelled':
      return {who, what: `cancelled event #${id}`, icon: 'x', tone: 'warning'};
    case 'event_deleted':
      return {who, what: `deleted event #${id}`, icon: 'trash'};
    case 'event_checked_in':
      return {who, what: `checked in a ticket of event #${id}`, icon: 'check-circle'};
    case 'event_arrival_changed':
      return {who, what: `${meta.arrived ? 'marked somebody as arrived' : 'took back that somebody arrived'} at event #${id}`, icon: 'check-circle'};
    case 'event_ticket_sent':
      return {who, what: `sent a ticket of event #${id} again`, icon: 'mail'};
    case 'event_ticket_cancelled':
      return {who, what: `cancelled a ticket of event #${id}`, icon: 'x'};
    case 'event_room_opened':
      return {who, what: `opened the online room of event #${id}`, icon: 'video'};
    case 'payments_provider_changed':
      return {who, what: 'changed how the site is paid', icon: 'credit-card', tone: 'warning', detail: typeof meta.provider === 'string' ? `Now ${meta.provider}` : undefined};
    case 'payments_price_created':
      return {who, what: `added price #${id}`, icon: 'credit-card'};
    case 'payments_price_archived':
      return {who, what: `stopped selling price #${id}`, icon: 'credit-card'};
    case 'booking_export_made':
      return {who, what: `made a file of ${files}`, icon: 'download', tone: 'warning', detail: rowsText};
    case 'booking_export_downloaded':
      return {who, what: `downloaded a file of ${files}`, icon: 'download', tone: 'warning', detail: rowsText};
    case 'routing_history_exported':
      return {who, what: `downloaded the answers of form #${id}`, icon: 'download', tone: 'warning', detail: rowsText};
    case 'api_key_created':
      return {who, what: `made API key #${id}`, icon: 'key'};
    case 'api_key_deleted':
      return {who, what: `deleted API key #${id}`, icon: 'key'};
    case 'api_key_used':
      return {who, what: `used API key #${id}`, icon: 'key'};
    case 'role_invite_created':
      return {who, what: `invited someone to ${role}`, icon: 'mail'};
    case 'role_invite_accepted':
      return {who, what: `accepted an invitation to ${role}`, icon: 'user-plus', tone: 'brand'};
    case 'role_invite_revoked':
      return {who, what: `withdrew an invitation to ${role}`, icon: 'x'};
    default:
      return {
        who,
        what:
          event.action.replaceAll('_', ' ') + (event.target ? ` (${event.target})` : ''),
        icon: 'activity',
      };
  }
}

const splitTarget = (target: string): [string, string] => {
  const at = target.indexOf(':');
  return at < 0 ? [target, ''] : [target.slice(0, at), target.slice(at + 1)];
};

/** `user_roles_changed` keeps `{added, removed}`: "Added admin · Removed editor". */
function roleChanges(meta: Record<string, unknown>): string | undefined {
  const list = (value: unknown) =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  const added = list(meta.added);
  const removed = list(meta.removed);
  const parts = [
    added.length ? `Added ${added.join(', ')}` : '',
    removed.length ? `Removed ${removed.join(', ')}` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : undefined;
}
