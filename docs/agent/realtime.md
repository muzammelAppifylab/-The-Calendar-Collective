---
title: Realtime: live updates, chat, who's online
read-when: before anything that should change on screen without a reload: a live order or job status, a new-message badge, chat, comments appearing, a live dashboard or scoreboard, "who's online" or "who's viewing", typing indicators, notifying other tabs or people of a change
---
The platform carries this app's live updates. Nothing to install, no key or service to ask for. Helpers:
`src/platform/realtime.ts` (server code only) and `src/platform/realtime-client.ts` (the browser), both managed. They
came with template 0.10.31: a site below that has neither, so upgrade it first (`upgrade.md`).

## Always the platform's realtime
Live updates go through these helpers. Never add a realtime service of your own (a hosted pub/sub, a WebSocket server,
a Durable Object, long polling against your own routes) unless the OWNER asks for one in so many words. The page's
security policy only lets the browser talk to this site's own address, and the helpers already use it.

The owner turns Realtime on once on the dashboard (**Plugins → Realtime**, a Realtime pack). Until then every server call
answers `not_enabled` and the browser stays unconnected. Tell the owner in one plain line where to turn it on. Don't build
a way around it, and keep the page working without it: realtime makes a page fresher, it must never be the only way to
see something.

## How it fits
1. Your server saves the change (the order, the message), THEN calls `publish()` with a small event.
2. Every browser listening on that channel gets it at once (`useChannel`) and updates what it shows, usually by
   re-fetching the record from your own API.
3. Who may listen is YOUR decision: the browser asks your route for a token; your route checks the person and asks the
   platform for a token that grants exactly what they may see ("you authorise, the platform mints").

## Channels
| Name | Who can listen | Use for |
| --- | --- | --- |
| `news`, `scores.42` | anyone with the page open, no token | things that are public anyway: a public scoreboard, "new posts" |
| `private-…` | only a token that grants it | one person's or one team's data: `private-user.17`, `private-order.1042`, `private-team.4` |
| `presence-…` | only a token that grants it, with `sub` | the same, plus who is on it: `presence-doc.88`, `presence-room.42` |

- Names: letters, digits and `_ - = @ , . ; :`, up to 164. Put your record's id in it, never an email or a name.
- **Anything not public is `private-` or `presence-`.** A plain channel is readable by anyone who guesses its name.
- Patterns in a token end with `*` (the rest of the name). End them at a dot: `private-team.4.*`, never `private-team.4*`
  (that also matches team 40).

## The token route (server)
Write one route, in your own Hono app, that only signed-in people reach, and grant only what that person may see:
```ts
// src/server/routes/realtime.ts (yours): mounted under /site-api
import {connectionToken} from '../../platform/realtime';

app.post('/realtime/token', requireUser, async c => {
  const user = c.get('user');
  const teams = await teamIdsOf(user.id); // YOUR check: only what this person may see
  const res = await connectionToken(c.req.url, {
    sub: String(user.id),
    info: {name: user.name},
    channels: [`private-user.${user.id}`, ...teams.map(t => `private-team.${t}.*`), 'presence-room.*'],
  });
  if (!res.ok) return c.json({error: res.problem}, res.problem === 'not_enabled' ? 404 : 503);
  return c.json({token: res.token});
});
```
- `POST /site-api/realtime/token` is where the browser helper looks by default (`connectRealtime({tokenUrl})` to change it).
- Pages for people who aren't signed in need no token: public channels only (`connectRealtime({tokenUrl: null})`, or let
  the route answer 401).
- `info` is what OTHER people on a presence channel see (a display name, an avatar URL). Never an email, a phone or a role.
- A grant is checked when a channel is joined. Someone removed from a team keeps receiving until their token expires
  (default 1 hour, `ttlSeconds` 60 to 86,400) or they reload: use a shorter `ttlSeconds` where that matters.
- `channelToken({channel, sub, socketId})` grants exactly one channel, bound to one connection, for a channel decided on
  the spot.

## Publishing (server)
```ts
import {publish} from '../../platform/realtime';

await db.order.update({where: {id}, data: {status: 'shipped'}}); // first YOUR write
await publish(c.req.url, {channels: [`private-user.${order.userId}`], event: 'order.updated', data: {id, status: 'shipped'}});
```
- **After** your write is saved, and never let the request fail because an event didn't go: log the problem and answer as
  usual. A browser that missed an event catches up when it re-fetches.
- `data` is a hint, 10 KB at most: ids and the few fields the screen needs. Never secrets, never another person's data
  on a channel they share, never a whole record "to save a fetch".
- `excludeSocketId`: the browser that made the change already shows it; pass its `connectRealtime().socketId()` (sent with
  its request) so it doesn't get its own event back.
- Many events at once: `publishBatch()` (100 deliveries a call). A burst of thousands belongs in a background job
  (`background-jobs.md`), batched.
- Event names: your own (`order.updated`, `message.new`), not `client-…`, `phx_…` or `presence_…`.

## Listening (browser)
```tsx
import {useChannel, usePresence, useRealtimeStatus} from '../platform/realtime-client';

function OrderStatus({order, userId}) {
  const query = useQuery(...);                       // the record, from your own API
  useChannel(`private-user.${userId}`, 'order.updated', data => {
    if ((data as {id?: number})?.id === order.id) query.refetch();
  });
  const status = useRealtimeStatus();
  useEffect(() => { if (status === 'open') query.refetch(); }, [status]); // back online: catch up
  ...
}

const people = usePresence(`presence-doc.${docId}`); // [{id, info}], one per person
```
- One connection per page, shared by every hook; channels are joined while something listens.
- `channel` may be `null` until you know it (the user is still loading): nothing is joined.
- A channel the token doesn't grant is never joined (`onError` in the options says why); nothing else breaks.

## Problems to handle
| `problem` | What to do |
| --- | --- |
| `not_enabled` | Realtime is off for this site: tell the owner where to turn it on (Plugins → Realtime). The page keeps working. |
| `limit_reached` | This month's messages are used up: nothing was sent. Tell the owner (a bigger Realtime pack, or wait for the month); never retry in a loop. Publish less: one event per change, not per field. |
| `invalid` | Your call is wrong (a name, a size, a missing `sub`): fix the code. `message` says what. |
| `rate_limited` | Too many calls: publish less often (batch, or one event per change, not per field). |
| `try_later` | The platform is busy or not answering: log it; the next change publishes again. |

## Checking it works
Don't stop at "it builds": check live updates in the Preview, the way the owner will use them.
1. Open the page in the Preview (the browser joins), then run `npm run platform -- realtime`. It shows the Preview's own
   realtime: people connected (and the limit), the channels pages are listening on, the last 15 minutes (published,
   delivered to browsers) and the latest connections, with why any was turned away and what to fix.
2. Send what your server would: `npm run platform -- realtime send private-user.17 order.updated --data '{"status":"paid"}'`.
   The page listening on that channel and event updates at once; if not, run step 1 again.
3. Read it as a checklist:
   - no connections at all: the page never connected (`connectRealtime`/`useChannel` not on the page, or the page
     didn't load in the Preview);
   - turned away with a token reason (`expired`, `bad_signature`, `malformed`, …): your `POST /site-api/realtime/token`
     route is wrong (it must answer with a fresh `connectionToken()`);
   - connected but the channel isn't busy: the token didn't grant that channel, or the page uses another name;
   - published but delivered to nobody: no page was listening on those exact channel names when you published.
The live site's numbers are the owner's (Plugins → Realtime in the dashboard); never send test events to the live site.

## Preview, staging and local development
- The editor's Preview and the staging copy have their own realtime, separate from the live site, with a small number of
  connections. Events there never reach the live site's visitors, and the other way round.
- On your own computer (no Site Key) nothing connects: `publish()` prints the event in the terminal and answers
  `test: true`, and the browser stays offline. Test realtime in the Preview.
