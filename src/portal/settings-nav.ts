import type {Extra} from '../lib/extras';
import type {Abilities} from '../lib/types';

type Ability = keyof Abilities;

/** `ability`: shown when the visitor has any of them, or every one of `together`. */
export interface Gate {
  ability?: Ability | Ability[];
  together?: Ability[];
}

/** It only HIDES a link: the route's guard is the enforcement. */
export const allowed = (item: Gate, abilities: Abilities | undefined) =>
  !item.ability || (Array.isArray(item.ability) ? item.ability : [item.ability]).some(ability => abilities?.[ability]) || Boolean(item.together?.every(ability => abilities?.[ability]));

/** Works here, in any way: a client holds no ability at all. */
export const isStaff = (abilities: Abilities | undefined) => Boolean(abilities && Object.values(abilities).some(Boolean));

/**
 * Settings is ONE screen, a tab for each thing somebody comes to set. The built-in payments are managed where the site
 * is, so Payments is a tab only for a site that wants its own account (`extra`).
 */
export const SETTINGS_TABS = [
  {value: 'general', label: 'Contact', ability: ['manageBookingSettings', 'seeSetup']},
  {value: 'booking', label: 'Booking rules', ability: ['manageBookingSettings', 'seeSetup']},
  {value: 'look', label: 'Look and words', ability: ['manageBookingSettings', 'seeSetup']},
  {value: 'payments', label: 'Payments', ability: ['managePayments', 'seePayments'], extra: 'ownpay'},
  {value: 'tools', label: 'Extra tools', ability: ['manageBookingSettings', 'seeSetup']},
] as const satisfies ({value: string; label: string; extra?: Extra} & Gate)[];
export type SettingsTab = (typeof SETTINGS_TABS)[number]['value'];

export const settingsTabsFor = (abilities: Abilities | undefined, on: readonly Extra[]) =>
  SETTINGS_TABS.filter(tab => allowed({ability: [...tab.ability]}, abilities) && (!('extra' in tab) || on.includes(tab.extra)));
export const SETTINGS_GATE: Gate = {ability: ['manageBookingSettings', 'seeSetup', 'managePayments', 'seePayments']};

/** The tools on `/payments`, each once it is on. */
export const SELLING_TABS = [
  {value: 'packages', label: 'Packages', extra: 'packages'},
  {value: 'coupons', label: 'Coupons', extra: 'coupons'},
  {value: 'links', label: 'Payment links', extra: 'paylinks'},
] as const satisfies {value: string; label: string; extra: Extra}[];
