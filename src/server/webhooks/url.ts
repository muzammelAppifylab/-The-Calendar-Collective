import {WEBHOOK_LIMITS} from '../../lib/webhooks';

/**
 * Where a webhook may be sent (SSRF), Worker-safe: no `node:net`, no DNS. Decided from the URL alone, on
 * save AND again right before every send (as Event's `webhookUrlProblem` and IntelForm's `ssrf.ts`):
 *
 *   - `https:` only, on the standard port, with no user name or password in it;
 *   - a domain name, never an IP address in any notation (`new URL` turns `0x7f.1`, `2130706433`, `0177.0.0.1`
 *     and `127.1` into a dotted quad; IPv6, IPv4-mapped IPv6 and zone ids keep their brackets), nor a dotted
 *     quad inside a name (`127.0.0.1.example.com`);
 *   - no loopback alias, single-label name, private or reserved suffix (`.local`, `.internal`, `.lan`…), nor a
 *     public "IP echo" name that resolves to whatever address is written in it (`10-0-0-1.sslip.io`, `nip.io`)
 *     or always to loopback (`lvh.me`, `localtest.me`).
 *
 * What text can't see: a public name whose DNS points at a private address. A Worker has no DNS lookup; the
 * platform refuses its internal network (`403 Egress blocked`), and a delivery never follows a redirect, so a
 * redirect can't lead past these checks either.
 */

const PRIVATE_SUFFIXES = [
  '.localhost',
  '.localdomain',
  '.local',
  '.internal',
  '.intranet',
  '.lan',
  '.home',
  '.corp',
  '.private',
  '.test',
  '.example',
  '.invalid',
  '.arpa',
  '.onion',
  '.alt',
  '.svc',
  '.consul',
];
/** Names that are loopback by convention (/etc/hosts aliases). */
const LOOPBACK_NAMES = new Set(['localhost', 'localhost.localdomain', 'ip6-localhost', 'ip6-loopback', 'broadcasthost']);
/** Public wildcard-DNS services: `127.0.0.1.nip.io`, `10-0-0-1.sslip.io`, or loopback whatever the name. */
const IP_ECHO_DOMAINS = [
  'nip.io',
  'sslip.io',
  'xip.io',
  'nip.direct',
  'traefik.me',
  'lvh.me',
  'localtest.me',
  'vcap.me',
  'lacolhost.com',
  'localhost.direct',
  'local.gd',
  'backname.io',
];
/** A dotted quad as a run of labels anywhere in a name. */
const EMBEDDED_IPV4 = /(^|\.)(\d{1,3}\.){3}\d{1,3}(\.|$)/;

/** Why a receiver URL is not allowed (words for the form), or `null` when it is fine. Pure. */
export function webhookUrlProblem(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return 'Enter the receiver’s address.';
  if (raw.length > WEBHOOK_LIMITS.url) return `Keep the address under ${WEBHOOK_LIMITS.url} characters.`;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'Enter a full address such as https://hooks.example.com/bookings';
  }
  if (url.protocol !== 'https:') return 'The address must start with https://';
  if (url.username || url.password) return 'Take the user name and password out of the address.';
  if (url.port && url.port !== '443') return 'Use the standard https port.';
  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  if (host.startsWith('[') || host.includes(':') || host.includes('%')) return 'Use a domain name, not an IP address.';
  // An all-numeric (or hex-looking) host is an IP address whatever its notation.
  if (/^[0-9.]+$/.test(host) || /^(0x[0-9a-f]*\.?)+$/i.test(host)) return 'Use a domain name, not an IP address.';
  if (EMBEDDED_IPV4.test(host)) return 'Use a domain name, not an IP address.';
  if (!host.includes('.')) return 'Use a public domain name.';
  if (LOOPBACK_NAMES.has(host) || host.startsWith('localhost.') || PRIVATE_SUFFIXES.some(s => host.endsWith(s))) return 'Use a public domain name.';
  if (IP_ECHO_DOMAINS.some(d => host === d || host.endsWith(`.${d}`))) return 'Use a public domain name.';
  // `new URL` turns Unicode names into punycode (xn--), so anything else is not a plain DNS name.
  if (!/^[a-z0-9.-]+$/.test(host) || host.includes('..') || host.split('.').some(l => !l || l.startsWith('-') || l.endsWith('-'))) {
    return 'Use a public domain name.';
  }
  return null;
}
