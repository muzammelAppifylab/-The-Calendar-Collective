import type {AppointmentStatus} from './booking';

/**
 * Managed services (C50, docs/API.md): an admin's template, and each host's own copy of it. The parts the template locks are
 * the same on every copy, and only the template changes them; the rest is the host's. Shared by the server and the form.
 */
export const MANAGED_LIMITS = {templates: 50, hosts: 100} as const;

/** What can be locked, as the form shows it. A part's fields (`PART_KEYS`) are locked together: they depend on one another. */
export const MANAGED_PARTS = [
  {part: 'title', label: 'Name and colour'},
  {part: 'length', label: 'Length and group size'},
  {part: 'price', label: 'Price'},
  {part: 'questions', label: 'Questions and guests'},
  {part: 'places', label: 'Where you meet'},
  {part: 'hours', label: 'Hours'},
  {part: 'times', label: 'Time rules: days ahead, notice, gaps'},
  {part: 'limits', label: 'Meeting limits'},
  {part: 'rules', label: 'Who can book, and requests'},
  {part: 'changes', label: 'Cancelling and moving'},
  {part: 'texts', label: 'Texts, emails and calendar entry'},
] as const;
export type ManagedPart = (typeof MANAGED_PARTS)[number]['part'];
export const PART_IDS: readonly ManagedPart[] = MANAGED_PARTS.map(p => p.part);

/** The keys of a service's edit (`PATCH /site-api/appointments/manage/:id`), as sent and as read, in each part. */
export const PART_KEYS: Record<ManagedPart, readonly string[]> = {
  title: ['title', 'tag'],
  length: ['durationMin', 'durationOptions', 'capacity'],
  price: ['priceKeys', 'lengthPrices', 'payWhere'],
  questions: ['questions', 'allowGuests'],
  places: ['locations', 'hideAddress', 'recordMeeting', 'recordingFor', 'roomPeople', 'locationKind', 'locationText', 'meetingUrl', 'legacyLocation'],
  hours: ['scheduleId', 'weeklyHours', 'dateOverrides', 'timezone'],
  times: ['slotStepMin', 'bufferBeforeMin', 'bufferAfterMin', 'bookingWindowDays', 'windowWeekdays', 'bookingFrom', 'bookingUntil', 'bookingDates', 'minNoticeMin', 'startTimes', 'lockTimezone'],
  limits: ['maxPerDay', 'maxPerWeek', 'maxPerMonth', 'maxPerYear', 'maxMinutesPerDay', 'maxMinutesPerWeek', 'maxMinutesPerMonth'],
  rules: ['allowRepeat', 'maxUpcoming', 'emailRule', 'emailDomains', 'requireAccount', 'members', 'approval', 'approvalNoticeMin', 'approveThenPay', 'payWithinHours', 'offerTimes', 'holdMin', 'waitMin', 'connectNow', 'seriesMax'],
  changes: ['allowCancel', 'allowMove', 'movePastDays', 'cancelCutoffMin', 'policyText'],
  texts: ['description', 'calendarTitle', 'calendarText', 'confirmationRedirectUrl', 'redirectDetails', 'notifyCancelled', 'notifyNoShow', 'bookingLayout', 'visibility', 'replyTo'],
};

/** Names and lengths first: what most people mean by "the same for everybody". */
export const DEFAULT_LOCKS: readonly ManagedPart[] = ['title', 'length', 'price', 'questions'];

export const isPart = (value: unknown): value is ManagedPart => typeof value === 'string' && (PART_IDS as readonly string[]).includes(value);
/** The locks as stored (a JSON array), unknown ones dropped, in the order above. */
export const locksOf = (json: unknown): ManagedPart[] => (Array.isArray(json) ? PART_IDS.filter(p => json.includes(p)) : []);

/** The keys of an edit that `locks` keep from the host. */
export const lockedKeys = (locks: readonly ManagedPart[]) => new Set(locks.flatMap(p => PART_KEYS[p]));

/**
 * An edit as the form may send it: a template without what only a service has, a host's copy without what the admin locked or
 * who hosts it. The server refuses these; sending them would refuse the rest too. Pure.
 */
export function withoutLocked<T extends object>(body: T, service: {isTemplate: boolean; managed: ManagedCopy | null}): Partial<T> {
  if (!service.isTemplate && !service.managed) return body;
  const locked = lockedKeys(service.managed?.locks ?? []);
  const drop = new Set(['hostId', 'groupId', 'assignment', 'rrMode', 'hosts', 'chooseMin', 'chooseMax', 'extraHours', ...(service.managed ? locked : ['status', 'scheduleId', 'bannerFileId', 'type', 'combos'])]);
  // A field's texts in other languages are locked with it.
  const texts = (value: unknown) => (value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([field]) => !locked.has(field))) : value);
  return Object.fromEntries(Object.entries(body).flatMap(([key, value]) => (drop.has(key) ? [] : [[key, key === 'texts' ? texts(value) : value]]))) as Partial<T>;
}

/** On a service (`AppointmentAdmin`): it is a host's copy; `locks` are set by the admin. */
export interface ManagedCopy {
  template: string;
  locks: ManagedPart[];
}

export interface TemplateSummary {
  id: number;
  title: string;
  tag: number | null;
  durationMin: number;
  group: {id: number; name: string} | null;
  /** Everybody in the team has one. */
  forGroup: boolean;
  copies: number;
  locks: ManagedPart[];
}

export interface TemplateCopy {
  id: number;
  slug: string;
  host: {id: number; name: string};
  status: AppointmentStatus;
}

export interface TemplateDetail extends Omit<TemplateSummary, 'copies'> {
  startLive: boolean;
  copies: TemplateCopy[];
  /** Who may have one: the team's people, or (no team) every host. */
  people: {id: number; name: string}[];
}

export interface TemplateInput {
  locks: ManagedPart[];
  groupId: number | null;
  forGroup: boolean;
  /** Ignored with `forGroup`: then it is the team's people. */
  hostIds: number[];
  /** New copies take bookings at once. */
  startLive: boolean;
}
