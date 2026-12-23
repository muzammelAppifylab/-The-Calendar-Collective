---
title: Meetings and webinars: scheduling, going live, who may join
read-when: before anything with a live video session: a meeting, a class, a coaching call, a webinar, a live event, a booking that ends in a call
---
The platform runs live meetings and webinars for this site: the rooms, the video, the recordings. Nothing to
install, no key or secret to ask for. Helper: `src/platform/meetings.ts` (server code only; managed). A site
built before it has no helper: call the same routes the way `src/platform/video.ts` calls video (the Site Key
as `authorization: Bearer`, the platform's own address, a timeout), from your own `src/server/` code.

## Always the platform's meetings
Every live session in the app is the platform's. Never offer, suggest or scaffold a meeting service's own
account (Zoom, Google Meet, Teams, Jitsi, a video API) unless the OWNER asks for one in so many words; then
build it and tell them plainly that the platform doesn't support or watch over it and that its cost is theirs.
No package (`E_MEETING_NEEDS_PACKAGE`, `usage().blocked === 'needs_package'`): tell the owner in one plain line
to add a meetings package on the dashboard's **Plugins → Meetings** page, and don't build a way around it.

## Meeting or webinar?
| The session is… | `kind` |
| --- | --- |
| Everyone can talk and share: a call, a class, coaching, a team meeting | `meeting` |
| A few hosts on stage, everyone else watches: a talk, a launch, a live event | `webinar` |

Both can be recorded (`recording: true`).

## Minutes: the package pays for them
The owner's package has minutes each month. Going live HOLDS the planned minutes (`durationMinutes`, or what is
left if less); ending keeps the minutes really used and gives the rest back. A session that's never ended is
ended by the platform when its time runs out. Limits: 300 minutes and 300 people per session at most, and the
package's own people cap (`usage().maxPeople`). Set your OWN, lower limits per feature (a 30-minute call is 30).
Never show minutes left to visitors: it is the owner's business.

## The flow
1. **Schedule** (`createMeeting`): from your route, after YOUR check that this person may create one. Pass your
   own record's id as `externalRef` (the booking, the class): a retried create answers the same meeting.
   Keep the returned `meeting.id` in your own table.
2. **Go live** (`startMeeting(url, id, host)`): only for the person YOUR app decided is the host. The answer has
   the host's link. Out of minutes: `E_MEETING_MINUTES_OUT`: tell the host in plain words, never retry in a loop.
3. **Join** (`meetingLink(url, id, user, role)`): one fresh link per person per click, AFTER your check that
   they may join (paid, a member, invited, the booking is theirs). Only while it's live (`E_MEETING_NOT_LIVE`
   before: show "Starts at …"). `role: 'host'` makes a co-host: only for people your app made hosts.
4. **End** (`endMeeting`) or **cancel** before it starts (`cancelMeeting`).
5. **Recording** (`meetingRecording`): the platform deletes it 30 days after the session. To keep it, save
   it into this app's videos (next section). Never download it or copy it anywhere else.

`user.id` is YOUR id for the person (never their email); `user.name` is what the room shows.

## Keeping a recording (`saveMeetingRecording`)
The recording becomes one of this app's videos (`video.md`): same player, same "who may watch" rules,
and it counts toward the owner's hours of video kept. The platform copies it; no file passes through
this site, and the app never sees a link to the raw recording.
1. Save from YOUR route, after YOUR check that this person may keep it (the owner, an admin, the host),
   or from a job YOU own (`background-jobs.md`), e.g. "keep every class recording". Only once the
   session ended: `ready` from `meetingRecording()`. Before that: `E_MEETING_RECORDING_NOT_READY`.
2. The answer is `saving` with a `videoId`: keep `videoId` in YOUR table next to the session.
3. Check `meetingRecording()` from a background job every few minutes until `saved`, `failed` or
   `deleted` (a copy can take hours). Never make a visitor wait on it, never loop in a request.
4. `saved`: play it as any video, a fresh `playback()` per viewer after YOUR check (`video.md`).
5. `failed`: tell the owner in plain words and offer "Try again" (calling save again starts over)
   before `deletesAfter`.
No video plan or no room left: tell the OWNER to add video or hours on the dashboard's **Storage**
page; the platform keeps its copy until `deletesAfter` meanwhile. Never offer another place to keep it.

## Never
- A join link in static HTML, a cache, an email sent in advance, a log or a table: links are short-lived and
  personal. Email a link to YOUR page ("Join the session"), which checks the person, then asks for a link.
- A link for someone your app didn't check, or the host's link for anyone but the host.
- `startMeeting` from a page anyone can open, or on a timer: a person starts it (or a job that YOU own the
  rules for, `background-jobs.md`).
- Your own page at `/room/…` or `/webinar/…`: those paths open the platform's rooms on this site's address.

## Errors to handle (`code`)
| Code | Say |
| --- | --- |
| `E_MEETING_NEEDS_PACKAGE` | the owner adds a meetings package (dashboard), visitors see "not available yet" |
| `E_MEETING_MINUTES_OUT` | "This month's meeting minutes are used up" (owner); visitors: "not available right now" |
| `E_MEETING_TOO_LONG`, `E_MEETING_TOO_MANY_PEOPLE` | the field's limit, under the field |
| `E_MEETING_NOT_LIVE`, `E_MEETING_OVER` | "Starts at …" / "This session has ended" |
| `E_MEETING_ENGINE`, `E_PLATFORM_UNREACHABLE` | "Meetings aren't answering. Try again in a minute." |
| `E_MEETING_NO_RECORDING` | "This session has no recording" |
| `E_MEETING_RECORDING_NOT_READY` | "The recording isn't ready yet" (look again from a job) |
| `E_MEETING_RECORDING_EXPIRED` | "This recording was deleted 30 days after the session" |
| `E_VIDEO_NEEDS_PLAN`, `E_VIDEO_KEPT_LIMIT`, `E_VIDEO_TRIAL` | the owner adds video or hours (dashboard **Storage**); visitors: "not available right now" |
| `E_VIDEO_TOO_MANY_UPLOADS` | wait a few minutes and save again (from a job) |
