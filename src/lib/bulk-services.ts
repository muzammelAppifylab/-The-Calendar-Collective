import type {AppointmentSummary} from './booking';

/** What `POST /site-api/appointments/manage/bulk` may do. */
export const SERVICE_ACTIONS = ['publish', 'draft', 'pause', 'resume', 'delete'] as const;
export type ServiceAction = (typeof SERVICE_ACTIONS)[number];

export interface ServicesDone {
  /** The services it was done to. */
  done: number[];
  /** Those left as they were, and why (a sentence). */
  skipped: {id: number; reason: string}[];
}

type State = Pick<AppointmentSummary, 'status' | 'paused'>;
const CHANGES: Record<ServiceAction, (a: State) => boolean> = {
  publish: a => a.status !== 'LIVE',
  draft: a => a.status === 'LIVE',
  // A draft can't be booked anyway.
  pause: a => a.status === 'LIVE' && !a.paused,
  resume: a => a.paused,
  delete: () => true,
};

/** Of the chosen services, those this action changes: the others are that way already. Pure. */
export const servicesFor = <T extends State>(rows: readonly T[], action: ServiceAction): T[] => rows.filter(CHANGES[action]);
