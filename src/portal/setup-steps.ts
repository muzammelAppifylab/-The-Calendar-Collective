import {queryOptions, useQuery} from '@tanstack/react-query';

import {isPriced} from '../lib/prices';
import {bookingApi} from './booking-api';
import {bookingSettingsQuery, emailProblemQuery, hostCalendarsQuery, meetingsReadyQuery, NO_APPOINTMENT_FILTER, ownerSettingsQuery, paymentsQuery, pricesQuery, schedulesQuery} from './queries';
import type {SettingsTab} from './settings-nav';
import type {Me} from './shared';
import type {IconName} from './ui';

export interface SetupStep {
  label: string;
  detail: string;
  done: boolean | undefined;
  /** Still being read. `done` undefined without it: it could not be read, and nothing waits for it. */
  waiting?: boolean;
  to?: string;
  /** A tab of Settings. */
  tab?: SettingsTab;
  /** On Availability: this person's own hours, never the first host's. */
  mine?: boolean;
  icon: IconName;
}

/** The first page of live services. */
const liveServicesQuery = queryOptions({
  queryKey: ['appointments', 'first', 'live'],
  queryFn: () => bookingApi.appointments({...NO_APPOINTMENT_FILTER, status: 'LIVE'}),
});

/**
 * What it takes to start taking bookings, in the order somebody new does it, each read from the site itself
 * (nothing is ticked by hand). Only steps this person can do; payments and online meetings only once a live
 * service needs them. Every read is a first page or one row.
 */
export function useBookingSetup(me: Me | undefined): SetupStep[] {
  const abilities = me?.abilities;
  const isOwner = Boolean(me?.viewer.platformOwner);
  const services = Boolean(abilities?.manageAppointments || abilities?.manageOwnAppointments);
  const hours = Boolean(abilities?.manageSchedules || abilities?.manageOwnSchedules);
  const settings = Boolean(abilities?.manageBookingSettings);
  const live = useQuery({...liveServicesQuery, enabled: services});
  const schedules = useQuery({...schedulesQuery(null), enabled: hours});
  const calendar = useQuery({...hostCalendarsQuery(null), enabled: hours});
  const booking = useQuery({...bookingSettingsQuery, enabled: settings});
  const email = useQuery({...emailProblemQuery, enabled: settings});
  const owner = useQuery({...ownerSettingsQuery, enabled: settings && isOwner});
  const items = live.data?.items;
  const paid = Boolean(items?.some(isPriced));
  const payments = useQuery({...paymentsQuery, enabled: paid && Boolean(abilities?.managePayments)});
  // The site's own checkout says itself whether it can take a payment.
  const prices = useQuery({...pricesQuery, enabled: payments.data?.provider === 'platform'});
  const meetings = useQuery({...meetingsReadyQuery, enabled: settings && Boolean(items?.some(a => a.locationKinds.includes('PLATFORM_MEETING')))});

  const steps: SetupStep[] = [];
  // The owner arrives through the platform as "Site owner", with no address.
  if (isOwner) steps.push({label: 'Add your name', detail: 'Clients see who they are booked with.', done: me?.viewer.name !== 'Site owner', to: '/account', icon: 'user'});
  if (hours) {
    steps.push({
      label: 'Set your weekly hours',
      detail: 'When people can book you.',
      // A service may carry its own hours instead.
      done: schedules.data ? schedules.data.items.length > 0 || Boolean(items?.length) : undefined,
      waiting: schedules.isPending,
      to: '/availability',
      mine: true,
      icon: 'clock',
    });
    // Said only when it stopped working: connecting one is a choice.
    if (calendar.data?.calendars.some(c => c.vanished)) {
      steps.push({label: 'Look at your calendar settings', detail: 'Many bookings’ entries disappeared from your calendar at once. No booking was cancelled.', done: false, to: '/availability', mine: true, icon: 'calendar'});
    }
    if (calendar.data?.calendars.some(c => c.problem)) {
      steps.push({label: 'Reconnect your calendar', detail: 'It can’t be read any more, so new events in it don’t block bookings.', done: false, to: '/availability', mine: true, icon: 'calendar'});
    }
  }
  if (services) {
    steps.push({label: 'Publish your first service', detail: 'What people book, how long it takes and where.', done: items ? items.length > 0 : undefined, waiting: live.isPending, to: '/appointments', icon: 'calendar'});
  }
  if (settings) {
    const contact = booking.data?.settings;
    steps.push({
      label: 'Say how clients reach you',
      detail: 'An email or phone number, shown on booking pages and in emails.',
      done: contact ? Boolean(contact.contactEmail || contact.contactPhone) : undefined,
      waiting: booking.isPending,
      to: '/settings',
      icon: 'phone',
    });
    if (isOwner) {
      steps.push({
        label: 'Say where your own booking emails go',
        detail: 'Your account has no email address here, so new bookings can’t reach you yet.',
        done: owner.data && contact ? Boolean(owner.data.ownerEmail || contact.contactEmail) : undefined,
        waiting: owner.isPending || booking.isPending,
        to: '/settings',
        icon: 'mail',
      });
    }
    if (email.data?.problem) steps.push({label: 'Get booking emails going out', detail: email.data.problem.message, done: false, icon: 'mail'});
  }
  if (payments.data) {
    const {provider, providers} = payments.data;
    const own = provider !== 'platform';
    const ready = own ? Boolean(providers.find(p => p.provider === provider)?.ready) : prices.data?.ready;
    steps.push({
      label: 'Set up payments',
      detail: own ? 'You have a paid service: finish connecting your own account.' : 'You have a paid service: connect a payment company in the dashboard where you manage this site, under Payments.',
      done: ready,
      waiting: !own && prices.isPending,
      // The built-in payments are not set up here.
      ...(own ? {to: '/settings', tab: 'payments' as const} : {}),
      icon: 'credit-card',
    });
  }
  if (meetings.data) {
    steps.push({
      label: 'Turn on online meetings',
      detail: 'A live service meets online here: add a meeting package in the dashboard where you manage this site, under Plugins.',
      done: meetings.data.available ?? undefined,
      icon: 'video',
    });
  }
  return steps;
}
