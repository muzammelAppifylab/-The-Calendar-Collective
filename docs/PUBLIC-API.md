# The public API and AI assistants

Other tools can read and make bookings with a **key**, and AI assistants can do the same through MCP. Nothing is open
until somebody makes a key: Dashboard → Webhooks and API → API keys.

Code: `src/server/public-api/` (`keys.ts` the key check, `operations.ts` what a key can do, `endpoints.ts` the addresses,
`v1.ts` the API, `mcp.ts` the assistants), `src/server/routes/api-keys.ts` the dashboard's list.

## Keys

- Made by holders of `site:api_key:manage` (nobody by default, the owner always). At most 20 per site.
- Shown once. Only its SHA-256 and last 4 characters are kept.
- **A key acts as the person who made it**, with what they may do at that moment: a host's key sees and changes their own
  bookings only, and email addresses are masked unless they may see them. It stops working when they are suspended,
  deleted or lose `site:api_key:manage`. Changing their password does not stop it: remove the key.
- Three reaches: `read` (services, free times, bookings), `book` (also book, move, cancel, mark a no-show), `all` (also
  contacts, and erasing a client's details).
- It opens these addresses only, never the dashboard's own.
- Send it as `Authorization: Bearer <key>` or `X-API-Key: <key>`, never in a URL.
- At most 120 calls a minute per key: `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` on every answer; over it
  `429` with `Retry-After`. The dashboard's own limit on staff bookings counts too.
- Each change is in Activity twice: what was done, and `api_key_used` with the key's name.

## The API: `/site-api/v1`

`GET /site-api/v1/openapi.json` (no key) describes every address, field and answer in OpenAPI 3.1. It is made from the
same list as the routes, and a test compares it with what the API answers.

| Address | Key | |
| --- | --- | --- |
| `GET /services`, `GET /services/{id}` | read | what the key's maker may book clients into. `paused` (clients can't book it now), `membersOnly` (clients need a membership) and `waitingList` (they can wait for a place when it is full) say what clients meet: a key can still book it, and the waiting list itself is not in the API |
| `GET /services/{id}/times?from&to&timezone&duration&hostId` | read | free times, at most 42 days at a time |
| `GET /bookings?period&from&to&timezone&status&serviceId&hostId&search&cursor` | read | 25 a page; `nextCursor` for the next |
| `GET /bookings/{id}` | read | with answers, guests and the hosts' note |
| `POST /bookings` | book | `Idempotency-Key` needed; confirmed at once, nothing is charged |
| `POST /bookings/{id}/move`, `/cancel`, `/no-show` | book | answers the booking as it is now; `/cancel` takes `{reason?, emailClient?}` (`emailClient`: `true` emails the client, `false` tells them nothing, left out = as the service is set) |
| `GET /contacts?search&cursor`, `GET /contacts/{id}` | all | |
| `DELETE /contacts/{id}`, `POST /contacts/erase` `{email}` | all | erase a client's details; no undo; refused while they have a booking to come or a refund owed |

To be told of bookings instead of asking, use a webhook (docs/API.md "Owner: outgoing webhooks"): its message holds the client's
name, email and phone only when `includeClient` is on.

Each runs the dashboard's own route, so its rules hold: clashes, limits, seats, locks, emails, webhooks, calendars. Errors
are the Site API's `{error, message, fields?}`. No cookies are read and no CORS header is sent: call it from a server, not
from a web page (the key would be public there).

```sh
curl https://YOUR-SITE/site-api/v1/bookings \
  -H "Authorization: Bearer $KEY" -H "Idempotency-Key: $(uuidgen)" -H "Content-Type: application/json" \
  -d '{"serviceId": 3, "start": "2027-01-07T10:00:00Z", "timezone": "Europe/London", "firstName": "Maria", "email": "maria@example.com"}'
```

## AI assistants: `/site-api/mcp`

The Model Context Protocol over Streamable HTTP, written from the specification of 2026-07-28 (stateless), and answering
assistants that still speak 2025-11-25 and 2025-06-18 (`initialize`, no session). The same keys, reaches and limits.

Tools: `list_services`, `find_times`, `list_bookings`, `get_booking`, and with a key that can book `book`, `move_booking`,
`cancel_booking`. Those three first answer with what they would do, and do it when called again with `confirm: true`. `book`
needs an email address, and says so first when the service is paused or for members only. The same booking asked for twice within ten minutes is one booking.

Connecting, from each product's own documentation (read 23 December 2026; not tried with a live site yet):

| Assistant | How |
| --- | --- |
| Claude | a custom connector with the address, signing in with an API key sent as `x-api-key` ([request headers](https://claude.com/docs/connectors/custom/add-unlisted.md#authenticate-with-request-headers)) |
| Claude Code | `claude mcp add --transport http bookings https://YOUR-SITE/site-api/mcp --header "Authorization: Bearer KEY"` ([docs](https://code.claude.com/docs/en/mcp)) |
| VS Code | an `http` server with a `headers` entry ([docs](https://code.visualstudio.com/docs/copilot/reference/mcp-configuration)) |
| ChatGPT | not possible with a key: it needs an OAuth sign-in, which this site doesn't have ([docs](https://developers.openai.com/apps-sdk/build/auth)) |
