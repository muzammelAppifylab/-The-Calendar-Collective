import type {ActivityRow} from '../lib/activity';
import {CONTACT_ACTION_LABELS, type ContactActionKind} from '../lib/contact-actions';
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
 * listed here still shows, as its own words ("something happened"). The names come from `/site-api/activity`: only
 * those this reader may see. Without one (no permission, or it is gone), what kind of thing it was: a number says nothing.
 */
export function describe(event: ActivityRow): Line {
  const line = words(event);
  const detail = [event.targetNote, line.detail].filter(Boolean).join(' · ');
  return {...line, detail: detail || undefined};
}

function words(event: ActivityRow): Line {
  const who = event.actor?.name ?? 'Someone';
  const [kind, id] = event.target ? splitTarget(event.target) : [null, null];
  const onSelf = kind === 'user' && event.actor !== null && String(event.actor.id) === id;
  const user =
    kind === 'user' && id ? (onSelf ? 'themselves' : (event.targetName ?? 'someone who left')) : 'someone';
  const meta = event.meta ?? {};
  // What was deleted keeps its name in `meta`.
  const name = kind === 'user' ? null : (event.targetName ?? (typeof meta.name === 'string' && meta.name ? meta.name : null));
  const role = kind === 'role' && id ? `the “${name ?? id}” role` : 'a role';
  /** `poll “Team lunch”`, or `a poll` */
  const the = (noun: string) => (name ? `${noun} “${name}”` : `${/^[aeiou]/.test(noun) ? 'an' : 'a'} ${noun}`);
  /** One that changes contacts has no name: what it does says which. */
  const contactRule = `the contact automation “${CONTACT_ACTION_LABELS[meta.action as ContactActionKind] ?? 'Change a contact'}”`;
  /** A booking is known by its client; its service is the line under it. */
  const booking = name ? `${name}’s booking` : 'a booking';
  const client = name ?? 'a client';
  const request = name ? `${name}’s request` : 'a request';
  const automatic = name ? `the automatic email “${name}”` : 'an automatic email';
  const contact = name ?? 'a contact';
  const answered = {detail: meta.ok === true ? 'Delivered' : meta.ok === false ? 'Not delivered' : undefined};
  const many = `${typeof meta.bookings === 'number' ? meta.bookings : 'several'} booking${meta.bookings === 1 ? '' : 's'}`;

  const services = `${typeof meta.services === 'number' ? meta.services : 'several'} appointment${meta.services === 1 ? '' : 's'}`;
  const named = name ? `, “${name}”` : '';
  const files = meta.kind === 'contacts' ? 'contacts' : meta.kind === 'tickets' ? 'tickets' : 'bookings';
  const rowsText = typeof meta.rows === 'number' ? `${meta.rows.toLocaleString()} ${meta.rows === 1 ? 'line' : 'lines'}` : undefined;

  const keyName = typeof meta.key === 'string' ? meta.key : name;
  const key = keyName ? `API key “${keyName}”` : 'an API key';

  // Staff unticked "Email the client".
  const quiet = meta.emailClient === false ? {detail: 'The client wasn’t emailed: staff chose not to'} : {};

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
        who: onSelf ? who : (event.targetName ?? 'Someone'),
        what: 'was signed out to be safe: an old sign-in was used again',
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
      return {who, what: `created ${the('appointment')}`, icon: 'calendar', tone: 'brand'};
    case 'appointment_changed':
      return {who, what: `changed ${the('appointment')}`, icon: 'calendar', detail: Array.isArray(meta.parts) && meta.parts.length ? `Changed: ${meta.parts.join(', ')}` : undefined};
    case 'appointment_type_changed':
      return {who, what: `changed the type of ${the('appointment')}`, icon: 'calendar', detail: meta.type === 'MAGIC_SLOT' ? 'Now a Magic Slot' : meta.type === 'STANDARD' ? 'Now a standard appointment' : undefined};
    case 'appointment_deleted':
      return {who, what: `deleted ${the('appointment')}`, icon: 'trash', tone: 'danger'};
    case 'appointment_paused':
      return {who, what: `paused bookings of ${the('appointment')}`, icon: 'clock'};
    case 'appointment_resumed':
      return {who, what: `opened bookings of ${the('appointment')} again`, icon: 'check-circle'};
    case 'appointments_publish':
      return {who, what: `published ${services} at once`, icon: 'calendar'};
    case 'appointments_draft':
      return {who, what: `moved ${services} to drafts at once`, icon: 'calendar'};
    case 'appointments_pause':
      return {who, what: `paused bookings of ${services} at once`, icon: 'clock'};
    case 'appointments_resume':
      return {who, what: `opened bookings of ${services} again at once`, icon: 'check-circle'};
    case 'appointments_delete':
      return {who, what: `deleted ${services} at once`, icon: 'trash', tone: 'danger'};
    // One that changes contacts sends no email.
    case 'automation_created':
      if (meta.action) return {who, what: `added ${contactRule}`, icon: 'contact', tone: 'brand'};
      return {who, what: `added ${the('booking email')}`, icon: 'mail', tone: 'brand'};
    case 'automation_on':
      if (meta.action) return {who, what: `turned on ${contactRule}`, icon: 'contact'};
      return {who, what: `turned on ${the('booking email')}`, icon: 'mail'};
    case 'automation_off':
      if (meta.action) return {who, what: `turned off ${contactRule}`, icon: 'contact'};
      return {who, what: `turned off ${the('booking email')}`, icon: 'mail'};
    case 'built_in_email_on':
    case 'built_in_email_off':
      return {who, what: `turned ${event.action === 'built_in_email_on' ? 'on' : 'off'} the client’s “${id === 'no_show' ? 'We missed you' : 'Cancelled'}” email for every appointment`, icon: 'mail'};
    case 'notice_address_added':
      return {who, what: `added a shared address for booking emails${typeof meta.label === 'string' ? `, “${meta.label}”` : ''}`, icon: 'mail', tone: 'brand'};
    case 'notice_address_removed':
      return {who, what: 'removed a shared address for booking emails', icon: 'mail'};
    case 'automation_deleted':
      if (meta.action) return {who, what: `deleted ${contactRule}`, icon: 'trash', tone: 'danger'};
      return {who, what: `deleted ${the('booking email')}`, icon: 'trash', tone: 'danger'};
    case 'one_off_link_created':
      return {who, what: `made a link for one client${name ? ` to book “${name}”` : ''}`, icon: 'link', tone: 'brand'};
    case 'one_off_link_revoked':
      return {who, what: `removed a link for one client${name ? ` to book “${name}”` : ''}`, icon: 'link', tone: 'warning'};
    case 'webhook_created':
      return {who, what: `added ${the('webhook')}`, icon: 'link', tone: 'brand', detail: meta.client === true ? 'With the clients’ details' : undefined};
    case 'webhook_updated':
      return {who, what: `changed ${the('webhook')}`, icon: 'link'};
    case 'webhook_on':
      return {who, what: `turned on ${the('webhook')}`, icon: 'link'};
    case 'webhook_off':
      return {who, what: `turned off ${the('webhook')}`, icon: 'link', tone: 'warning'};
    case 'webhook_secret_rotated':
      return {who, what: `made a new secret for ${the('webhook')}`, icon: 'key'};
    case 'webhook_deleted':
      return {who, what: `deleted ${the('webhook')}`, icon: 'trash', tone: 'danger'};
    case 'webhook_tested':
      return {who, what: `sent a test to ${the('webhook')}`, icon: 'code', ...answered};
    case 'webhook_sent_again':
      return {who, what: `sent a message to ${the('webhook')} again`, icon: 'code', ...answered};
    case 'slack_on':
      return {who, what: 'turned on the Slack messages', icon: 'link'};
    case 'slack_off':
      return {who, what: 'turned off the Slack messages', icon: 'link', tone: 'warning'};
    case 'slack_tested':
      return {who, what: 'sent a test to Slack', icon: 'code', ...answered};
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
      return {who, what: 'changed how a calendar is used', icon: 'settings'};
    case 'calendar_cancel_stopped':
      return {who, what: 'had many calendar entries disappear at once', icon: 'calendar', tone: 'warning', detail: `${Number(meta.missing ?? 0)} entries. No booking was cancelled.`};
    case 'schedule_holidays_added':
      return {who, what: `added public holidays to ${the('schedule')}`, icon: 'sun', detail: `${Number(meta.added ?? 0)} days off`};
    case 'limit_group_created':
    case 'limit_group_changed':
    case 'limit_group_deleted':
      return {who, what: `${event.action === 'limit_group_created' ? 'added' : event.action === 'limit_group_changed' ? 'changed' : 'removed'} a limit over several appointments`, icon: 'clock'};
    case 'booking_made':
      return {who, what: `made a booking for ${client}`, icon: 'calendar-check', ...(meta.waiting === true ? {detail: 'From the waiting list'} : {})};
    case 'booking_approved':
      return {who, what: `approved ${request}`, icon: 'check-circle', ...(meta.free === true ? {detail: 'Nothing to pay'} : {})};
    case 'booking_confirmed_unpaid':
      return {who, what: `confirmed ${booking} without payment`, icon: 'check-circle'};
    case 'booking_pay_extended':
      return {who, what: `gave ${client} more time to pay`, icon: 'clock'};
    case 'booking_declined':
      return {who, what: `declined ${request}`, icon: 'x', tone: 'warning', ...quiet};
    case 'client_blocked':
      return {who, what: id ? `blocked ${client} from booking` : 'blocked somebody from booking', icon: 'ban', tone: 'warning'};
    case 'client_unblocked':
      return {who, what: 'let a blocked person book again', icon: 'check-circle'};
    case 'booking_moved':
      return {who, what: `moved ${booking} to another time`, icon: 'clock'};
    case 'booking_handed_over':
      return {who, what: `handed ${booking} to another host`, icon: 'users'};
    case 'booking_cancelled':
      // Entries deleted in the host's own calendar.
      if (meta.via === 'calendar') return {who, what: meta.bookings === 1 ? `cancelled ${booking}` : `cancelled ${many}`, icon: 'x', tone: 'warning', detail: 'Deleted in their calendar'};
      return {who, what: `cancelled ${booking}`, icon: 'x', tone: 'warning', ...quiet};
    case 'booking_no_show':
      return {who, what: `marked ${booking} as a no-show`, icon: 'user-x', tone: 'warning'};
    case 'booking_note_saved':
      return {who, what: meta.length === 0 ? `cleared the note on ${booking}` : `wrote a note on ${booking}`, icon: 'pencil'};
    case 'booking_refunded':
      return {who, what: `marked ${booking} as refunded`, icon: 'credit-card'};
    case 'booking_paid':
      return {who, what: `marked ${booking} as paid at the location`, icon: 'credit-card'};
    case 'booking_not_paid':
      return {who, what: `took back that ${booking} was paid`, icon: 'credit-card'};
    // Payment links are gone; these lines are history.
    case 'pay_link_created':
      return {who, what: `made ${the('payment link')}`, icon: 'link'};
    case 'pay_link_stopped':
      return {who, what: `stopped ${the('payment link')}`, icon: 'x', tone: 'warning'};
    case 'pay_link_opened':
      return {who, what: `turned ${the('payment link')} on again`, icon: 'link'};
    case 'pay_link_sent':
      return {who, what: `emailed ${the('payment link')} to its client`, icon: 'mail'};
    case 'package_created':
      return {who, what: `made ${the('package')}`, icon: 'plus'};
    case 'package_edited':
      return {who, what: `changed ${the('package')}`, icon: 'pencil'};
    case 'package_deleted':
      return {who, what: `deleted ${the('package')}`, icon: 'trash', tone: 'danger'};
    case 'package_corrected':
      return {who, what: `corrected the slots of a client’s ${name ? the('package') : 'package'}`, icon: 'pencil'};
    case 'membership_corrected':
      return {who, what: 'corrected the slots of a client’s membership', icon: 'pencil'};
    case 'coupon_created':
      return {who, what: `made ${the('coupon')}`, icon: 'plus'};
    case 'coupon_stopped':
      return {who, what: `stopped ${the('coupon')}`, icon: 'x', tone: 'warning'};
    case 'sale_refunded':
      return {who, what: `marked ${the('payment')} as refunded`, icon: 'credit-card'};
    case 'booking_email_changed':
      return {who, what: `changed the email address of ${client}`, icon: 'mail'};
    case 'booking_attended':
      return {who, what: `undid the no-show on ${booking}`, icon: 'check-circle'};
    case 'booking_message_sent':
      return {who, what: `emailed ${client}`, icon: 'mail'};
    case 'booking_move_asked':
      return {who, what: `asked ${client} to choose a new time`, icon: 'clock'};
    case 'booking_guests_changed':
      return {who, what: `changed the guests of ${booking}`, icon: 'users'};
    case 'booking_guest_no_show':
      return {who, what: `marked that a guest of ${booking} didn’t come`, icon: 'user-x'};
    case 'booking_guest_came':
      return {who, what: `took back that a guest of ${booking} didn’t come`, icon: 'users'};
    case 'booking_host_no_show':
      return {who, what: `marked that the host of ${booking} didn’t come`, icon: 'user-x'};
    case 'booking_host_came':
      return {who, what: `took back that the host of ${booking} didn’t come`, icon: 'users'};
    case 'bookings_cancel':
      return {who, what: `cancelled ${many} at once`, icon: 'x', ...quiet};
    case 'bookings_no_show':
      return {who, what: `marked ${many} as no-shows at once`, icon: 'user-x'};
    case 'bookings_approve':
      return {who, what: `approved ${many} at once`, icon: 'check'};
    case 'bookings_decline':
      return {who, what: `declined ${many} at once`, icon: 'x', ...quiet};
    case 'booking_place_changed':
      return {who, what: `changed where ${booking} meets`, icon: 'pencil'};
    case 'booking_places_changed':
      return {who, what: `moved the bookings of ${the('appointment')} to its new address, number or link`, icon: 'pencil'};
    case 'booking_recording_saved':
      return {who, what: `saved the recording of ${booking}`, icon: 'video'};
    case 'booking_recording_shared':
      return {who, what: `let ${client} watch the recording of their booking`, icon: 'video'};
    case 'booking_recording_unshared':
      return {who, what: `kept the recording of ${booking} for staff only`, icon: 'video'};
    case 'booking_session_cancelled':
      return {who, what: `cancelled the whole group session of ${booking}`, icon: 'x', tone: 'warning', ...quiet};
    case 'booking_set_cancelled':
      return {who, what: name ? `cancelled what was left of the bookings made together with ${name}’s` : 'cancelled what was left of bookings made together', icon: 'x', tone: 'warning', ...quiet};
    case 'booking_link_resent':
      return {who, what: `sent ${client} the link to their booking again`, icon: 'mail'};
    case 'contact_erased':
      return {who, what: 'erased a client’s details', icon: 'trash', tone: 'warning', detail: typeof meta.bookings === 'number' ? `${meta.bookings} booking${meta.bookings === 1 ? '' : 's'}` : undefined};
    case 'contact_added':
      return {who, what: name ? `added ${name} to the contacts` : 'added a contact', icon: 'user-plus'};
    case 'contact_edited':
      return {who, what: `edited the details of ${contact}`, icon: 'pencil'};
    case 'contact_listed':
      if (typeof meta.people === 'number') return {who, what: `${meta.on === false ? 'took' : 'put'} ${meta.people === 1 ? '1 contact' : `${meta.people} contacts`} ${meta.on === false ? 'off' : 'on'} a list`, icon: 'list'};
      return {who, what: `${meta.on ? 'put' : 'took'} ${contact} ${meta.on ? 'on' : 'off'} a list`, icon: 'list'};
    case 'contact_note_added':
      return {who, what: `wrote a note about ${contact}`, icon: 'pencil'};
    case 'contact_note_deleted':
      return {who, what: `deleted a note about ${contact}`, icon: 'trash'};
    case 'contacts_imported':
      return {who, what: 'imported contacts', icon: 'download', detail: `${Number(meta.added ?? 0)} new, ${Number(meta.updated ?? 0)} updated`};
    case 'contact_setup_changed':
      return {who, what: meta.part === 'deals' ? `turned deals ${meta.on ? 'on' : 'off'}` : `changed the contact ${meta.part === 'fields' ? 'fields' : meta.part === 'lists' ? 'lists' : 'deal stages'}`, icon: 'settings'};
    case 'deal_added':
      return {who, what: `added ${the('deal')}`, icon: 'briefcase'};
    case 'deal_edited':
      return {who, what: `edited ${the('deal')}`, icon: 'pencil'};
    case 'deal_moved':
      return {who, what: `moved ${the('deal')} to another stage`, icon: 'briefcase'};
    case 'contacts_emailed':
      return {who, what: `emailed ${meta.people === 1 ? '1 contact' : `${Number(meta.people ?? 0).toLocaleString()} contacts`}`, icon: 'mail', tone: 'brand'};
    case 'contact_message_saved':
      return {who, what: `saved ${automatic} to contacts`, icon: 'mail'};
    case 'contact_message_deleted':
      return {who, what: `deleted ${automatic} to contacts`, icon: 'trash'};
    case 'contact_news_stopped':
      return {who, what: 'stopped news emails to a contact who asked for it', icon: 'mail'};
    case 'deal_deleted':
      return {who, what: `deleted ${the('deal')}`, icon: 'trash'};
    case 'signed_in_with_password':
      return {who, what: 'signed in', icon: 'user'};
    case 'sign_in_failed':
      return {who: null, what: `A sign-in failed for ${user}`, icon: 'lock', tone: 'warning'};
    case 'email_change_cancelled':
      return {who: null, what: `The change of ${user}’s email was cancelled`, icon: 'mail'};
    case 'host_profile_changed':
      return {who, what: onSelf ? 'changed their own page' : `changed the page of ${user}`, icon: 'user'};
    case 'group_created':
      return {who, what: `made ${the('team')}`, icon: 'users'};
    case 'group_changed':
      return {who, what: `changed ${the('team')}`, icon: 'users'};
    case 'group_deleted':
      return {who, what: `deleted ${the('team')}`, icon: 'trash'};
    case 'host_tag_created':
      return {who, what: `added a skill or language${named}`, icon: 'user'};
    case 'host_tag_changed':
      return {who, what: `changed a skill or language${named}`, icon: 'user'};
    case 'host_tag_deleted':
      return {who, what: `deleted a skill or language${named}`, icon: 'trash'};
    case 'appointment_pool_changed':
      return {who, what: `changed the hosts of ${the('appointment')}`, icon: 'users'};
    case 'appointment_match_changed':
      return {who, what: `${meta.on ? 'turned on' : 'turned off'} matching clients to hosts for ${the('appointment')}`, icon: 'users'};
    case 'template_shared':
      return {who, what: `shared ${the('template')} with hosts`, icon: 'copy'};
    case 'template_changed':
      return {who, what: `changed ${the('template')} and its copies`, icon: 'copy'};
    case 'template_deleted':
      return {who, what: `deleted ${the('template')}`, icon: 'trash'};
    case 'schedule_created':
      return {who, what: `made ${the('schedule')}`, icon: 'clock'};
    case 'schedule_deleted':
      return {who, what: `deleted ${the('schedule')}`, icon: 'trash'};
    case 'host_limits_changed':
      return {who, what: `changed how much ${onSelf ? 'they' : user} can be booked`, icon: 'clock'};
    case 'translation_changed':
      return {who, what: `changed the ${typeof meta.language === 'string' ? `${languageName(meta.language)} ` : ''}words clients read`, icon: 'pencil'};
    // Question forms are gone; these lines, and the one of their downloads, are history.
    case 'routing_form_created':
      return {who, what: `made ${the('form')}`, icon: 'list'};
    case 'routing_form_changed':
      return {who, what: `changed ${the('form')}`, icon: 'list'};
    case 'routing_form_deleted':
      return {who, what: `deleted ${the('form')}`, icon: 'trash'};
    case 'connect_answered':
      return {who, what: `answered a client who wanted to talk now${name ? `: ${name}` : ''}`, icon: 'video'};
    case 'waiting_removed':
      return {who, what: `took somebody off the waiting list of ${the('appointment')}`, icon: 'x'};
    case 'room_started':
      return {who, what: `started ${name ? `the meeting room “${name}”` : 'a meeting room'}`, icon: 'video'};
    case 'room_ended':
      return {who, what: `ended ${name ? `the meeting room “${name}”` : 'a meeting room'}`, icon: 'video'};
    case 'poll_created':
      return {who, what: `made ${the('poll')}`, icon: 'list'};
    case 'poll_changed':
      return {who, what: `changed ${the('poll')}`, icon: 'pencil'};
    case 'poll_closed':
      return {who, what: `closed ${the('poll')}`, icon: 'lock'};
    case 'poll_opened':
      return {who, what: `opened ${the('poll')} again`, icon: 'list'};
    case 'poll_chosen':
      return meta.auto === true ? {who: null, what: `The best time of ${the('poll')} was booked by itself`, icon: 'calendar-check'} : {who, what: `chose the time of ${the('poll')}`, icon: 'calendar-check'};
    case 'poll_answer_removed':
      return {who, what: `removed an answer from ${the('poll')}`, icon: 'x'};
    case 'poll_deleted':
      return {who, what: `deleted ${the('poll')}`, icon: 'trash'};
    case 'event_created':
      return {who, what: `made ${the('event')}`, icon: 'calendar'};
    case 'event_changed':
      return {who, what: `changed ${the('event')}`, icon: 'pencil'};
    case 'event_cancelled':
      return {who, what: `cancelled ${the('event')}`, icon: 'x', tone: 'warning'};
    case 'event_deleted':
      return {who, what: `deleted ${the('event')}`, icon: 'trash'};
    case 'event_checked_in':
      return {who, what: `checked in a ticket of ${the('event')}`, icon: 'check-circle'};
    case 'event_arrival_changed':
      return {who, what: `${meta.arrived ? 'marked somebody as arrived' : 'took back that somebody arrived'} at ${the('event')}`, icon: 'check-circle'};
    case 'event_ticket_sent':
      return {who, what: `sent a ticket of ${the('event')} again`, icon: 'mail'};
    case 'event_ticket_cancelled':
      return {who, what: `cancelled a ticket of ${the('event')}`, icon: 'x'};
    case 'event_ticket_left':
      return {who: null, what: `Somebody gave back their ticket of ${the('event')}`, icon: 'x'};
    case 'event_room_opened':
      return {who, what: `opened the online room of ${the('event')}`, icon: 'video'};
    case 'payments_provider_changed':
      return {who, what: 'changed how the site is paid', icon: 'credit-card', tone: 'warning', detail: typeof meta.provider === 'string' ? `Now ${PROVIDERS[meta.provider] ?? 'the built-in payments'}` : undefined};
    case 'payments_price_created':
      return {who, what: `added ${the('price')}`, icon: 'credit-card'};
    case 'payments_price_archived':
      return {who, what: `stopped selling ${the('price')}`, icon: 'credit-card'};
    case 'booking_export_made':
      return {who, what: `made a file of ${files}`, icon: 'download', tone: 'warning', detail: rowsText};
    case 'booking_export_downloaded':
      return {who, what: `downloaded a file of ${files}`, icon: 'download', tone: 'warning', detail: rowsText};
    case 'routing_history_exported':
      return {who, what: `downloaded the answers of ${the('form')}`, icon: 'download', tone: 'warning', detail: rowsText};
    case 'api_key_created':
      return {who, what: `made ${key}`, icon: 'key'};
    case 'api_key_deleted':
      return {who, what: `removed ${key}`, icon: 'trash', tone: 'danger'};
    case 'api_key_used':
      return {who, what: `${KEY_DID[String(meta.did)] ?? 'made a change'} with ${key}`, icon: 'key'};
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
          event.action.replaceAll('_', ' '),
        icon: 'activity',
      };
  }
}

/** What `api_key_used` keeps in `meta.did` (src/server/public-api/operations.ts). */
const KEY_DID: Record<string, string> = {book: 'booked', move: 'moved a booking', cancel: 'cancelled a booking', no_show: 'marked a no-show', erase: 'erased a client’s details'};

const PROVIDERS: Record<string, string> = {ezypay: 'Ezypay', stripe: 'Stripe', paypal: 'PayPal'};

const languageName = (code: string) => new Intl.DisplayNames(['en'], {type: 'language'}).of(code) ?? code;

const splitTarget = (target: string): [string, string] => {
  const at = target.indexOf(':');
  return at < 0 ? [target, ''] : [target.slice(0, at), target.slice(at + 1)];
};

/** Roles are kept by their short name: "front-desk" reads "Front desk". */
const roleName = (slug: string) => slug.charAt(0).toUpperCase() + slug.slice(1).replaceAll('-', ' ');

/** `user_roles_changed` keeps `{added, removed}`: "Added Admin · Removed Editor". */
function roleChanges(meta: Record<string, unknown>): string | undefined {
  const list = (value: unknown) =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').map(roleName) : [];
  const added = list(meta.added);
  const removed = list(meta.removed);
  const parts = [
    added.length ? `Added ${added.join(', ')}` : '',
    removed.length ? `Removed ${removed.join(', ')}` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : undefined;
}
