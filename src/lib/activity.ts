/**
 * The Activity screen's filters, shared by the route (`src/server/routes/activity.ts`) and the
 * screen (`src/portal/screens/activity.tsx`), so the browser and the server agree on them.
 */
import type {AuditRow} from './types';

/** One line of the log. `targetName`: what it was done to, by name, when this reader may see it and it still exists (a booking: its client). */
export interface ActivityRow extends AuditRow {
  /** A second name beside it: a booking's or an email's appointment. */
  targetNote?: string | null;
}

/** An email's subject as its name: without its `{{tags}}`. */
export const withoutTags = (subject: string) => subject.replace(/\{\{[^{}]*\}\}/g, '…');

/** "What": each kind is a FIXED list of audit actions (`grep -rn "audit(" src`). */
export const ACTIVITY_KINDS = {
  accounts: ['user_registered', 'registered', 'email_verified', 'email_change_requested', 'email_change_cancelled', 'email_changed', 'account_deleted', 'host_profile_changed'],
  security: [
    'signed_in_with_password',
    'sign_in_failed',
    'signed_in_with_code',
    'owner_signed_in',
    'owner_link_two_factor',
    'logout_all',
    'device_signed_out',
    'password_changed',
    'password_reset',
    'password_reset_requested',
    'two_factor_enabled',
    'two_factor_disabled',
    'recovery_codes_renewed',
    'recovery_code_used',
    'user_two_factor_disabled',
    'refresh_reuse_detected',
    'user_sessions_revoked',
    'user_suspended',
    'user_reactivated',
  ],
  roles: [
    'user_roles_changed',
    'role_created',
    'role_updated',
    'role_deleted',
    'role_invite_created',
    'role_invite_accepted',
    'role_invite_revoked',
    'group_created',
    'group_changed',
    'group_deleted',
    'host_tag_created',
    'host_tag_changed',
    'host_tag_deleted',
    'owner_claimed',
    'owner_transferred',
    'owner_removed',
  ],
  appointments: [
    'appointment_created',
    'appointment_changed',
    'appointment_type_changed',
    'appointment_deleted',
    'appointment_paused',
    'appointment_resumed',
    'appointments_publish',
    'appointments_draft',
    'appointments_pause',
    'appointments_resume',
    'appointments_delete',
    'appointment_pool_changed',
    'appointment_match_changed',
    'template_shared',
    'template_changed',
    'template_deleted',
    'schedule_created',
    'schedule_deleted',
    'host_limits_changed',
    'booking_settings_changed',
    'translation_changed',
    'routing_form_created',
    'routing_form_changed',
    'routing_form_deleted',
    'texts_on',
    'texts_off',
    'calendar_connected',
    'calendar_disconnected',
    'calendar_changed',
    'calendar_cancel_stopped',
    'schedule_holidays_added',
    'limit_group_created',
    'limit_group_changed',
    'limit_group_deleted',
    'automation_created',
    'automation_on',
    'automation_off',
    'automation_deleted',
    'built_in_email_on',
    'built_in_email_off',
    'notice_address_added',
    'notice_address_removed',
    'one_off_link_created',
    'one_off_link_revoked',
  ],
  bookings: ['booking_made', 'booking_approved', 'booking_confirmed_unpaid', 'booking_pay_extended', 'booking_declined', 'client_blocked', 'client_unblocked', 'booking_moved', 'booking_handed_over', 'booking_cancelled', 'booking_no_show', 'booking_note_saved', 'booking_refunded', 'booking_paid', 'booking_not_paid', 'booking_email_changed', 'booking_link_resent', 'booking_attended', 'booking_message_sent', 'booking_place_changed', 'booking_places_changed', 'booking_recording_saved', 'booking_session_cancelled', 'booking_set_cancelled', 'booking_move_asked', 'booking_guests_changed', 'booking_guest_no_show', 'booking_guest_came', 'booking_host_no_show', 'booking_host_came', 'bookings_cancel', 'bookings_no_show', 'bookings_approve', 'bookings_decline', 'connect_answered', 'waiting_removed', 'room_started', 'room_ended', 'poll_created', 'poll_closed', 'poll_opened', 'poll_chosen', 'poll_answer_removed', 'poll_deleted', 'booking_recording_shared', 'booking_recording_unshared', 'poll_changed'],
  events: ['event_created', 'event_changed', 'event_cancelled', 'event_deleted', 'event_checked_in', 'event_arrival_changed', 'event_ticket_sent', 'event_ticket_cancelled', 'event_ticket_left', 'event_room_opened'],
  payments: ['payments_provider_changed', 'payments_price_created', 'payments_price_archived', 'pay_link_created', 'pay_link_stopped', 'pay_link_opened', 'pay_link_sent', 'sale_refunded', 'package_created', 'package_edited', 'package_deleted', 'package_corrected', 'membership_corrected', 'coupon_created', 'coupon_stopped'],
  contacts: ['contact_added', 'contact_erased', 'contact_edited', 'contact_listed', 'contact_note_added', 'contact_note_deleted', 'contacts_imported', 'contact_setup_changed', 'deal_added', 'deal_edited', 'deal_moved', 'deal_deleted', 'contacts_emailed', 'contact_message_saved', 'contact_message_deleted', 'contact_news_stopped'],
  webhooks: ['webhook_created', 'webhook_updated', 'webhook_on', 'webhook_off', 'webhook_secret_rotated', 'webhook_deleted', 'webhook_tested', 'webhook_sent_again', 'slack_on', 'slack_off', 'slack_tested', 'api_key_created', 'api_key_deleted', 'api_key_used'],
  downloads: ['booking_export_made', 'booking_export_downloaded', 'routing_history_exported'],
} as const satisfies Record<string, readonly string[]>;

export type ActivityKind = keyof typeof ACTIVITY_KINDS;

export const ACTIVITY_KIND_OPTIONS: {value: '' | ActivityKind; label: string}[] = [
  {value: '', label: 'Everything'},
  {value: 'accounts', label: 'Sign-ups and emails'},
  {value: 'security', label: 'Sign-in and security'},
  {value: 'roles', label: 'Roles and access'},
  {value: 'appointments', label: 'Appointments'},
  {value: 'bookings', label: 'Bookings'},
  {value: 'events', label: 'Events'},
  {value: 'payments', label: 'Payments'},
  {value: 'contacts', label: 'Contacts'},
  {value: 'webhooks', label: 'Webhooks and API keys'},
  {value: 'downloads', label: 'Downloads of client data'},
];

/** "When": a window back from now. */
export const ACTIVITY_PERIODS = {day: 1, week: 7, month: 30, quarter: 90} as const;
export type ActivityPeriod = keyof typeof ACTIVITY_PERIODS;

export const ACTIVITY_PERIOD_OPTIONS: {value: '' | ActivityPeriod; label: string}[] = [
  {value: '', label: 'Any time'},
  {value: 'day', label: 'Last 24 hours'},
  {value: 'week', label: 'Last 7 days'},
  {value: 'month', label: 'Last 30 days'},
  {value: 'quarter', label: 'Last 90 days'},
];

/** "Who": part of the name of the person who did it. */
export const ACTIVITY_SEARCH_MAX = 80;

export const isActivityKind = (value: unknown): value is ActivityKind => typeof value === 'string' && Object.hasOwn(ACTIVITY_KINDS, value);
export const isActivityPeriod = (value: unknown): value is ActivityPeriod => typeof value === 'string' && Object.hasOwn(ACTIVITY_PERIODS, value);
