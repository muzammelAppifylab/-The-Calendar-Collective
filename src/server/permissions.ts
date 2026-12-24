import {abilitiesOf, type AbilitiesOf, codenamesOf, CORE_PERMISSIONS, definePermissions} from '../platform/auth/codenames';

/**
 * THE permission catalogue: every codename this site checks, declared ONCE.
 * Adding a permission is one entry here, plus its line in tests/permissions.test.ts
 * (docs/agent/roles-and-permissions.md):
 *
 *   - `PERMISSIONS.<KEY>` is its codename, for `requirePermission` / `can`;
 *   - `ability` adds a flag to `/me` `abilities` (and to the `Abilities` type)
 *     for the UI: portal nav items, buttons, `pageContext()` pages;
 *   - the row reaches the `permissions` table (the roles screen) on the next
 *     signed-in request after deploy, and `roles` get it that first time only
 *     (`src/platform/permission-sync.ts`). No migration;
 *   - tests/permissions.test.ts lists every shipped codename and ability, so
 *     `npm test` fails until you add the new one there too (on purpose: a
 *     renamed or lost permission never slips through).
 *
 * Never rename or reuse a shipped codename: roles hold it by name. Browser-safe
 * (no server imports): the portal reads the `Abilities` type from here.
 */
export const CATALOGUE = definePermissions({
  ...CORE_PERMISSIONS,

  // ---- The booking platform (docs/API.md) ----
  /** Create, edit and delete every appointment (`/dashboard/appointments`). */
  APPOINTMENT_MANAGE: {
    codename: 'site:appointment:manage',
    title: 'Manage appointments',
    description: 'Create, edit, publish and delete every appointment.',
    group: 'Appointments',
    ability: 'manageAppointments',
    roles: ['admin'],
  },
  /** The same, only for appointments the user hosts (give it to hosts who are not admins). */
  APPOINTMENT_MANAGE_OWN: {
    codename: 'site:appointment:manage_own',
    title: 'Manage own appointments',
    description: 'Create and edit appointments they host themselves.',
    group: 'Appointments',
    ability: 'manageOwnAppointments',
    roles: ['admin', 'host'],
  },
  /** Magic Slot appointments: create, switch to and edit (owners and admins). */
  MAGIC_SLOT_MANAGE: {
    codename: 'site:appointment:magic_slot',
    title: 'Manage Magic Slots',
    description: 'Create and edit Magic Slot appointments (the embeddable kind).',
    group: 'Appointments',
    ability: 'manageMagicSlots',
    roles: ['admin'],
  },
  /** Every host's availability schedules and time off (`/dashboard/availability`). */
  SCHEDULE_MANAGE: {
    codename: 'site:schedule:manage',
    title: 'Manage availability',
    description: "Create, edit and delete every host's schedules and time off.",
    group: 'Appointments',
    ability: 'manageSchedules',
    roles: ['admin'],
  },
  /** The same, only for the user's own schedules and time off (give it to hosts who are not admins). */
  SCHEDULE_MANAGE_OWN: {
    codename: 'site:schedule:manage_own',
    title: 'Manage own availability',
    description: 'Create, edit and delete their own schedules and time off.',
    group: 'Appointments',
    ability: 'manageOwnSchedules',
    roles: ['admin', 'host'],
  },
  /** Every host's public page and profile (`/dashboard/profile`, `/u/<slug>/`). */
  HOST_PROFILE_MANAGE: {
    codename: 'site:host_profile:manage',
    title: 'Manage host pages',
    description: "Edit every host's public page: its address, bio and time zone.",
    group: 'Appointments',
    ability: 'manageHostProfiles',
    roles: ['admin'],
  },
  /** The same, only for the user's own page (give it to hosts who are not admins). */
  HOST_PROFILE_MANAGE_OWN: {
    codename: 'site:host_profile:manage_own',
    title: 'Manage own host page',
    description: 'Edit their own public page: its address, bio and time zone.',
    group: 'Appointments',
    ability: 'manageOwnHostProfile',
    roles: ['admin', 'host'],
  },
  /** See every booking (the leads list). */
  BOOKING_READ: {
    codename: 'site:booking:read',
    title: 'See bookings',
    description: 'See every booking and its answers.',
    group: 'Bookings',
    ability: 'seeBookings',
    roles: ['admin'],
  },
  /** See bookings of the appointments the user hosts. */
  BOOKING_READ_OWN: {
    codename: 'site:booking:read_own',
    title: 'See own bookings',
    description: 'See bookings of appointments they host.',
    group: 'Bookings',
    ability: 'seeOwnBookings',
    roles: ['admin', 'host'],
  },
  /** Book for clients, move, hand over and cancel bookings, mark no-shows. */
  BOOKING_MANAGE: {
    codename: 'site:booking:manage',
    title: 'Manage bookings',
    description: 'Book for clients, move or cancel any booking, hand it to another host, and mark no-shows.',
    group: 'Bookings',
    ability: 'manageBookings',
    roles: ['admin'],
  },
  /** The same, for bookings of the appointments the user hosts. */
  BOOKING_MANAGE_OWN: {
    codename: 'site:booking:manage_own',
    title: 'Manage own bookings',
    description: 'Book clients into appointments they host, and move, cancel or mark no-shows on those bookings.',
    group: 'Bookings',
    ability: 'manageOwnBookings',
    roles: ['admin', 'host'],
  },
  /**
   * Full email addresses of invitees in the bookings list (others see `m•••@example.com`).
   * Owner's rule: an address is visible only to its own user and the owner, so no role gets it
   * by default (owners hold `*`); an owner may grant it.
   */
  BOOKING_EMAILS: {
    codename: 'site:booking:emails',
    title: 'See invitee email addresses',
    description: 'See full email addresses of people who booked (masked otherwise).',
    group: 'Bookings',
    ability: 'seeBookingEmails',
  },
  /**
   * CSV exports of bookings and contacts (step 2.9): personal data leaving the site, so a codename of its own
   * (docs/agent/security.md "PII"). An export holds only what the viewer may read (`site:booking:read` / `_own`).
   */
  BOOKING_EXPORT: {
    codename: 'site:booking:export',
    title: 'Export bookings',
    description: 'Download every booking and contact they can see as a CSV file.',
    group: 'Bookings',
    ability: 'exportBookings',
    roles: ['admin'],
  },
  /** The same, for the bookings of appointments they host (and those bookings' people). */
  BOOKING_EXPORT_OWN: {
    codename: 'site:booking:export_own',
    title: 'Export own bookings',
    description: 'Download the bookings and contacts of appointments they host as a CSV file.',
    group: 'Bookings',
    ability: 'exportOwnBookings',
  },
  /** Site-wide booking settings (guest booking on/off). */
  BOOKING_SETTINGS: {
    codename: 'site:booking:settings',
    title: 'Change booking settings',
    description: 'Turn guest booking on or off for the whole site.',
    group: 'Bookings',
    ability: 'manageBookingSettings',
    roles: ['admin'],
  },
  /**
   * Outgoing webhooks (`/dashboard/webhooks`, step 2.6): where booking events are sent, their signing
   * secrets, test sends, the delivery log. A webhook sends booking data out of the site, so no role gets
   * it by default (owners hold `*`); an owner may grant it.
   */
  WEBHOOK_MANAGE: {
    codename: 'site:webhook:manage',
    title: 'Manage webhooks',
    description: 'Send booking events to other services: add, change, test and remove webhooks and see their deliveries.',
    group: 'Integrations',
    ability: 'manageWebhooks',
  },
  /**
   * See the booking setup without changing it: appointments (Magic Slots included), availability, automations,
   * single-use links, host pages and limits, booking settings. Every GET of those screens lets it in and shows every
   * host's rows; every write still needs its manage codename (`src/server/read-access.ts`). The store preview's
   * read-only demo admin holds it (`prisma/demo-login.sql`).
   */
  SETUP_READ: {
    codename: 'site:setup:read',
    title: 'See the booking setup',
    description: 'See every appointment, availability, automation, single-use link, host page and the booking settings, without changing them.',
    group: 'Appointments',
    ability: 'seeSetup',
    roles: ['admin'],
  },
  /**
   * See the webhooks and their deliveries without changing them (never a signing secret: only its last 4). Like
   * `site:webhook:manage`, no role gets it by default (owners hold `*`): a webhook's address can carry a token.
   */
  WEBHOOK_READ: {
    codename: 'site:webhook:read',
    title: 'See webhooks',
    description: 'See the webhooks and their deliveries, without changing them or seeing their secrets.',
    group: 'Integrations',
    ability: 'seeWebhooks',
  },

  /**
   * Keys for the public API and AI assistants (`/dashboard/webhooks`, "Webhooks and API"). A key takes booking data
   * out of the site and acts as the person who made it, so no role gets it by default (owners hold `*`). It is checked
   * again on every use of a key: whoever loses it, loses their keys' access too.
   */
  API_KEY_MANAGE: {
    codename: 'site:api_key:manage',
    title: 'Manage API keys',
    description: 'Make keys for other tools and AI assistants that act as them, and see and remove every key.',
    group: 'Integrations',
    ability: 'manageApiKeys',
  },

  /**
   * Teams of hosts and who looks after each (`/dashboard/users`, "Teams"). Making somebody a team's admin lets them reach
   * other people's bookings and hours, so the routes also ask for `all` of what a team's admin may reach (routes/groups.ts):
   * nobody gives away more than they have.
   */
  GROUP_MANAGE: {
    codename: 'site:group:manage',
    title: 'Manage teams',
    description: 'Make teams of hosts, choose who looks after each, and turn on a team’s page.',
    group: 'Users',
    ability: 'manageGroups',
    roles: ['admin'],
  },

  // ---- Payments (docs/agent/payments-providers.md) ----
  /**
   * The Payments screen (`/dashboard/payments`): how paid bookings are paid (the built-in payments, or the
   * owner's own Ezypay, Stripe or PayPal) and the provider's prices. Changes where the money goes.
   */
  PAYMENTS_MANAGE: {
    codename: 'site:payments:manage',
    title: 'Manage payments',
    description: 'Choose how paid bookings are paid (built-in, Ezypay, Stripe or PayPal) and make their prices.',
    group: 'Payments',
    ability: 'managePayments',
    roles: ['admin'],
  },
  /** Open the Payments screen without changing it (the store preview's read-only demo admin has it). */
  PAYMENTS_VIEW: {
    codename: 'site:payments:view',
    title: 'See payment settings',
    description: 'See which payment provider is chosen, whether its keys are set, and its prices. Never a key.',
    group: 'Payments',
    ability: 'seePayments',
    roles: ['admin'],
  },
});

/** Codenames by key: `PERMISSIONS.APPOINTMENT_MANAGE` is `'site:appointment:manage'`. */
export const PERMISSIONS = codenamesOf(CATALOGUE);

export type Codename = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

/** What the UI may SHOW the visitor (`/me`); every route checks again. */
export type Abilities = AbilitiesOf<typeof CATALOGUE>;

/** The abilities a set of granted codenames gives (`/me`). */
export const abilitiesFor = (permissions: ReadonlySet<string>): Abilities => abilitiesOf(CATALOGUE, permissions);

/** A guest's abilities: every flag false. */
export const NO_ABILITIES: Abilities = abilitiesFor(new Set());
