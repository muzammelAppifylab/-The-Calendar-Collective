import type {Extra} from '../lib/extras';
import type {Abilities} from '../lib/types';
import type {IconName} from './ui';

type Ability = keyof Abilities;

/** `ability`: shown when the visitor has any of them, or every one of `together`. */
export interface Gate {
  ability?: Ability | Ability[];
  together?: Ability[];
}

export interface SettingsItem extends Gate {
  to: '/payments' | '/emails' | '/profile' | '/booking-settings' | '/webhooks' | '/users' | '/roles' | '/activity';
  label: string;
  detail: string;
  icon: IconName;
  /** Only once one of these tools is on (Settings › More tools). */
  extra?: Extra[];
}

/** It only HIDES a link: the route's guard is the enforcement. */
export const allowed = (item: Gate, abilities: Abilities | undefined) =>
  !item.ability || (Array.isArray(item.ability) ? item.ability : [item.ability]).some(ability => abilities?.[ability]) || Boolean(item.together?.every(ability => abilities?.[ability]));

/** The screens under Settings, in the order somebody new needs them. Their addresses are their own, so saved links go on working. */
export const SETTINGS_GROUPS: {title: string; items: SettingsItem[]}[] = [
  {
    title: 'Bookings',
    items: [
      // Its News part is for who manages every booking and sees the addresses.
      {to: '/emails', label: 'Emails', detail: 'What clients and your team get, and when.', icon: 'mail', ability: ['manageAppointments', 'manageOwnAppointments', 'seeSetup'], together: ['manageBookings', 'seeBookingEmails']},
      {to: '/profile', label: 'Your page', detail: 'Your public page: name, picture and services.', icon: 'globe', ability: ['manageHostProfiles', 'manageOwnHostProfile', 'seeSetup']},
      {to: '/booking-settings', label: 'Booking settings', detail: 'Rules for every service, and how clients reach you.', icon: 'settings', ability: ['manageBookingSettings', 'seeSetup']},
    ],
  },
  {
    title: 'Team',
    items: [
      {to: '/users', label: 'Users', detail: 'Who has an account, and who works here.', icon: 'users', ability: 'manageUsers'},
      {to: '/roles', label: 'Roles', detail: 'What each person may see and change.', icon: 'shield', ability: 'manageRoles'},
      {to: '/activity', label: 'Activity', detail: 'Who did what, and when.', icon: 'activity', ability: 'readAudit'},
    ],
  },
  {
    title: 'Other tools',
    items: [
      {to: '/payments', label: 'Packages, coupons and links', detail: 'More ways for clients to pay.', icon: 'credit-card', ability: ['managePayments', 'seePayments'], extra: ['packages', 'coupons', 'paylinks']},
      {to: '/webhooks', label: 'Webhooks and API', detail: 'Slack, other tools and AI assistants.', icon: 'code', ability: ['manageWebhooks', 'seeWebhooks', 'manageApiKeys'], extra: ['webhooks', 'api']},
    ],
  },
];

/** The tools on `/payments`, each once it is on. */
export const SELLING_TABS = [
  {value: 'packages', label: 'Packages', extra: 'packages'},
  {value: 'coupons', label: 'Coupons', extra: 'coupons'},
  {value: 'links', label: 'Payment links', extra: 'paylinks'},
] as const satisfies {value: string; label: string; extra: Extra}[];

export const SETTINGS_ITEMS = SETTINGS_GROUPS.flatMap(group => group.items);

/** The groups this visitor sees something in. */
export const settingsFor = (abilities: Abilities | undefined, on: readonly Extra[] = []) =>
  SETTINGS_GROUPS.map(group => ({...group, items: group.items.filter(item => allowed(item, abilities) && (!item.extra || item.extra.some(name => on.includes(name))))})).filter(group => group.items.length);
