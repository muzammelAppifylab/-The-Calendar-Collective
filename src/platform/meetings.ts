import {PLATFORM_HEADERS, platformOrigin, SiteKeyMissing} from './api';
import {config} from './config';

/**
 * Live meetings and webinars (`docs/agent/meetings.md`). Server code only: every call carries the
 * Site Key, which never reaches the browser. The owner adds a meeting package in the dashboard
 * (Plugins → Meetings); live minutes come out of it each month.
 *
 *   createMeeting()   schedule one (a meeting: everyone can talk; a webinar: hosts on stage, the
 *                     audience watches). Pass YOUR own id as `externalRef`: a retry is the same one.
 *   startMeeting()    the host goes live: the planned minutes are held from the package and the
 *                     answer has the host's link. Out of minutes: `E_MEETING_MINUTES_OUT`.
 *   meetingLink()     a link for ONE person, AFTER your own check that they may join (a paid
 *                     booking, a member, an invitee). Only while the session is live.
 *   endMeeting()      end it: the minutes actually used are kept, the rest go back.
 *   saveMeetingRecording()  keep a session's recording as one of this app's videos (`video.md`),
 *                     before the platform deletes it 30 days after the session.
 *   cancelMeeting(), getMeeting(), listMeetings(), meetingUsage(), meetingRecording()
 *
 * Links open on this app's own address (`/room/…`, `/webinar/…`): never cache, store or share
 * them, never put them in static HTML. Recordings are deleted 30 days after the session unless
 * saved with saveMeetingRecording().
 *
 * Every function resolves to `{ok: true, data}` or `{ok: false, status, code, message}`; it never
 * throws into a page (except SiteKeyMissing: no Site Key on this machine). Branch on `code`.
 */

export type MeetingResult<T> =
  | {ok: true; data: T}
  | {ok: false; status: number; code: string; message: string; retryAfter?: number};

export type MeetingKind = 'meeting' | 'webinar';
export type MeetingStatus = 'scheduled' | 'live' | 'ended' | 'cancelled';

export interface Meeting {
  id: number;
  kind: MeetingKind;
  title: string;
  externalRef: string | null;
  status: MeetingStatus;
  startsAt: string | null;
  durationMinutes: number;
  maxParticipants: number;
  recording: boolean;
  heldMinutes: number;
  usedMinutes: number;
  liveAt: string | null;
  endedAt: string | null;
}

export interface MeetingLink {
  url: string;
  expiresAt: string;
}

export interface MeetingUsage {
  available: boolean;
  /** Why not: `needs_package` (the owner hasn't added one), `trial`, `needs_app_plan`, `not_configured`. */
  blocked: string | null;
  package: {
    name: string;
    minutes: number;
    usedMinutes: number;
    heldMinutes: number;
    leftMinutes: number;
    resetsAt: string;
  } | null;
  /** People per session on this package (never above 300). */
  maxPeople: number;
  /** The longest one session can be, in minutes (300). */
  maxMinutes: number;
}

/** The platform's ceilings. Set your OWN, lower ones per feature. */
export const MAX_MEETING_MINUTES = 300;
export const MAX_MEETING_PEOPLE = 300;

const TIMEOUT_MS = 10000;

async function call<T>(
  requestUrl: string | URL,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown
): Promise<MeetingResult<T>> {
  const key = config.siteKey;
  if (!key) throw new SiteKeyMissing();
  let res: Response;
  try {
    res = await fetch(`${platformOrigin(requestUrl)}/api/site/v1/meetings${path}`, {
      method,
      headers: {
        ...PLATFORM_HEADERS,
        authorization: `Bearer ${key}`,
        ...(method === 'POST' ? {'content-type': 'application/json'} : {}),
      },
      ...(method === 'POST' ? {body: JSON.stringify(body ?? {})} : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return {ok: false, status: 0, code: 'E_PLATFORM_UNREACHABLE', message: 'Meetings did not answer. Try again.'};
  }
  const answer = (await res.json().catch(() => null)) as
    | {data?: T; errors?: Array<{code?: string; message?: string; retryAfter?: number}>}
    | null;
  if (res.ok && answer?.data !== undefined) return {ok: true, data: answer.data};
  const error = answer?.errors?.[0];
  const header = Number(res.headers.get('retry-after'));
  return {
    ok: false,
    status: res.status,
    code: error?.code ?? `HTTP_${res.status}`,
    message: error?.message ?? 'Meetings could not do that. Try again.',
    ...(Number.isFinite(header) && header > 0 ? {retryAfter: Math.ceil(header)} : {}),
  };
}

const idPath = (id: number | string) => {
  const n = Number(id);
  if (!Number.isInteger(n) || n < 1) throw new Error('Not a meeting id.');
  return `/${n}`;
};

/** A person as the platform sees them: YOUR id for them (never an email) and the name shown in the room. */
export interface MeetingPerson {
  id: string;
  name: string;
}

export interface CreateMeetingInput {
  title: string;
  kind?: MeetingKind;
  /** ISO date-time. */
  startsAt: string;
  /** 1 to 300. Going live holds this many minutes (or what is left, if less). */
  durationMinutes: number;
  /** People in the room at once (default: the package's cap). */
  maxParticipants?: number;
  /** Record it (meetings and webinars). Kept 30 days unless saved with saveMeetingRecording(). */
  recording?: boolean;
  /** YOUR id for it (the booking, the class): a retried create answers the same meeting. */
  externalRef?: string;
}

export function createMeeting(requestUrl: string | URL, input: CreateMeetingInput) {
  return call<{meeting: Meeting}>(requestUrl, 'POST', '', input);
}

export function getMeeting(requestUrl: string | URL, id: number | string) {
  return call<{meeting: Meeting}>(requestUrl, 'GET', idPath(id));
}

/** Newest first, `limit` (≤ 100) a page; pass the answer's `next` as `before` for the next page. */
export function listMeetings(requestUrl: string | URL, opts: {before?: number; limit?: number} = {}) {
  const q = new URLSearchParams();
  if (opts.before) q.set('before', String(opts.before));
  if (opts.limit) q.set('limit', String(opts.limit));
  const qs = q.toString();
  return call<{meetings: Meeting[]; next: number | null}>(requestUrl, 'GET', qs ? `?${qs}` : '');
}

/** The host goes live. Call it only for the person YOU decided is the host. */
export function startMeeting(requestUrl: string | URL, id: number | string, host: MeetingPerson) {
  return call<{meeting: Meeting; endsAt: string; link: MeetingLink}>(requestUrl, 'POST', `${idPath(id)}/start`, {host});
}

/** A link for one person, after YOUR check that they may join. `host` = a co-host. */
export function meetingLink(
  requestUrl: string | URL,
  id: number | string,
  user: MeetingPerson,
  role: 'host' | 'attendee' = 'attendee'
) {
  return call<MeetingLink>(requestUrl, 'POST', `${idPath(id)}/links`, {user, role});
}

export function endMeeting(requestUrl: string | URL, id: number | string) {
  return call<{meeting: Meeting; usedMinutes: number}>(requestUrl, 'POST', `${idPath(id)}/end`);
}

/** Cancel one that hasn't gone live (a live one is ended instead). */
export function cancelMeeting(requestUrl: string | URL, id: number | string) {
  return call<{meeting: Meeting}>(requestUrl, 'POST', `${idPath(id)}/cancel`);
}

/**
 * Where a session's recording stands:
 *   none        not recorded, not ended yet, or nothing was recorded
 *   processing  still being written after the end (look again in a few minutes)
 *   ready       kept by the platform until `deletesAfter`; not saved yet
 *   saving      being copied into this app's videos (minutes to hours)
 *   saved       one of this app's videos: `videoId`, played with `video.md`'s rules
 *   deleted     saved, then that video was deleted
 *   failed      saving failed (`error`); save again before `deletesAfter`
 *   expired     deleted 30 days after the session, never saved
 */
export type RecordingStatus =
  | 'none'
  | 'processing'
  | 'ready'
  | 'saving'
  | 'saved'
  | 'deleted'
  | 'failed'
  | 'expired';

export interface MeetingRecording {
  status: RecordingStatus;
  /** The session's minutes. */
  durationMinutes: number;
  /** When the platform deletes its copy (`ready`, `processing`, `failed`), else null. */
  deletesAfter: string | null;
  /** The video's id once saving starts (`saving`, `saved`), else null. */
  videoId: string | null;
  error: string | null;
}

export function meetingRecording(requestUrl: string | URL, id: number | string) {
  return call<{recording: MeetingRecording}>(requestUrl, 'GET', `${idPath(id)}/recording`);
}

/**
 * Keep the recording as one of this app's videos (counts toward the owner's hours of video kept).
 * Answers at once with `saving`; the copy takes minutes to hours: check `meetingRecording()` from a
 * background job, never while a visitor waits. Safe to call again: it answers the same save.
 * No video plan or no room: `E_VIDEO_NEEDS_PLAN` / `E_VIDEO_KEPT_LIMIT` (the platform keeps its
 * copy until `deletesAfter` meanwhile).
 */
export function saveMeetingRecording(
  requestUrl: string | URL,
  id: number | string,
  opts: {title?: string} = {}
) {
  return call<{recording: MeetingRecording}>(requestUrl, 'POST', `${idPath(id)}/recording/save`, opts);
}

/** This app's minutes this month and its caps (show "minutes left" to the owner, never to visitors). */
export function meetingUsage(requestUrl: string | URL) {
  return call<MeetingUsage>(requestUrl, 'GET', '/usage');
}
