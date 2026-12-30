/**
 * The pin of an in-person place: what the owner pastes (a Google Maps or OpenStreetMap link, or "latitude, longitude") read
 * into two numbers, by the service form and by the server alike. Only the text is read: a pasted address is never opened, so a
 * short link, which says nothing by itself, is refused with how to get the full one. Pure.
 */
export interface Pin {
  lat: number;
  lng: number;
}

/** The most a pasted link may be (Google's are long). */
export const PIN_TEXT_MAX = 2000;

export const PIN_PROBLEMS = {
  short: 'A short share link doesn’t say where the place is. Open it, then right-click the place (on a phone, press and hold it) and copy the two numbers, like 51.50335, -0.12764. Paste them here.',
  none: 'That link has no exact point in it. In Google Maps, right-click the place, click the two numbers to copy them, and paste them here.',
  range: 'Latitude goes from -90 to 90 and longitude from -180 to 180.',
  unknown: 'Paste a Google Maps or OpenStreetMap link, or the latitude and longitude, like 51.50335, -0.12764.',
} as const;
export type PinProblem = keyof typeof PIN_PROBLEMS;

const NUMBER = String.raw`[+-]?\d{1,3}(?:\.\d{1,20})?`;
const PAIR = new RegExp(String.raw`^(${NUMBER})(?:\s*[,;]\s*|\s+)(${NUMBER})$`);
const GOOGLE = /^(?:www\.|maps\.)?google\.(?:[a-z]{2,3}|com?\.[a-z]{2})$/;
const OSM = /^(?:www\.)?(?:openstreetmap\.org|osm\.org)$/;
const SHORT = /^(?:maps\.app\.goo\.gl|goo\.gl|g\.co|share\.google)$/;

const round = (n: number) => Math.round(n * 1e6) / 1e6 + 0;
const decoded = (text: string) => {
  try {
    return decodeURIComponent(text.replaceAll('+', ' '));
  } catch {
    return text;
  }
};
/** `51°30'12.1"N`, as Google Maps shows a point; minutes and seconds may be left out. */
const ANGLE = String.raw`(\d{1,3}(?:\.\d{1,20})?)\s*°\s*(?:(\d{1,2}(?:\.\d{1,20})?)\s*['′’]\s*(?:(\d{1,2}(?:\.\d{1,20})?)\s*(?:["″”]|''|′′|’’)\s*)?)?`;
const DEGREES = new RegExp(String.raw`^${ANGLE}([NS])[\s,;]*${ANGLE}([EW])$`, 'i');
const degreesOf = (text: string): [string, string] | null => {
  const m = DEGREES.exec(text);
  if (!m) return null;
  const angle = (at: number) => {
    const [minutes, seconds] = [Number(m[at + 1] ?? 0), Number(m[at + 2] ?? 0)];
    const value = Number(m[at]) + minutes / 60 + seconds / 3600;
    return minutes < 60 && seconds < 60 ? (/[sw]/i.test(m[at + 3]!) ? -value : value).toFixed(6) : null;
  };
  const [lat, lng] = [angle(1), angle(5)];
  return lat && lng ? [lat, lng] : null;
};
const pairOf = (raw: string | null | undefined): [string, string] | null => {
  const text = (raw ?? '').trim();
  const m = PAIR.exec(text);
  return m ? [m[1]!, m[2]!] : degreesOf(text);
};

/** Google: the place's own point first, then a point it was searched by, then the middle of the map. */
function inGoogle(url: URL): [string, string] | null {
  const path = decoded(url.pathname);
  const own = [...path.matchAll(new RegExp(`!3d(${NUMBER})!4d(${NUMBER})`, 'g'))].at(-1);
  if (own) return [own[1]!, own[2]!];
  for (const name of ['query', 'q', 'll', 'destination', 'daddr', 'center']) {
    const pair = pairOf(url.searchParams.get(name)?.replace(/^loc:/, ''));
    if (pair) return pair;
  }
  for (const part of path.split('/')) {
    const pair = pairOf(part);
    if (pair) return pair;
  }
  // The middle of a list of results, or of a route, is nobody's place.
  if (/\/maps\/(?:dir|search)\//.test(path)) return null;
  const middle = new RegExp(`/@(${NUMBER}),(${NUMBER})(?:,|$)`).exec(path);
  return middle ? [middle[1]!, middle[2]!] : null;
}

/** OpenStreetMap: the marker, else the middle of the map. */
function inOsm(url: URL): [string, string] | null {
  const marker = pairOf(`${url.searchParams.get('mlat')},${url.searchParams.get('mlon')}`) ?? pairOf(url.searchParams.get('marker'));
  if (marker) return marker;
  const middle = new RegExp(`map=\\d{1,2}(?:\\.\\d+)?/(${NUMBER})/(${NUMBER})(?:&|$)`).exec(decoded(url.hash));
  return middle ? [middle[1]!, middle[2]!] : null;
}

export function parsePin(raw: string): {pin: Pin} | {problem: PinProblem} {
  const text = raw.trim();
  if (!text || text.length > PIN_TEXT_MAX) return {problem: 'unknown'};
  let pair = pairOf(text);
  if (pair) {
    // "51,5" is one number written with a comma, not a place.
    if (!pair.some(n => n.includes('.'))) return {problem: 'unknown'};
  } else {
    let url: URL;
    try {
      url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    } catch {
      return {problem: 'unknown'};
    }
    const host = url.hostname;
    if (SHORT.test(host) || (OSM.test(host) && url.pathname.startsWith('/go/'))) return {problem: 'short'};
    if (GOOGLE.test(host)) pair = inGoogle(url);
    else if (OSM.test(host)) pair = inOsm(url);
    else return {problem: 'unknown'};
    if (!pair) return {problem: 'none'};
  }
  const [lat, lng] = [round(Number(pair[0])), round(Number(pair[1]))];
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? {pin: {lat, lng}} : {problem: 'range'};
}

/** `51.50335, -0.12764`: reads back as the same pin. */
export const pinText = ({lat, lng}: Pin): string => {
  const plain = (n: number) => n.toFixed(6).replace(/(\.\d+?)0+$/, '$1');
  return `${plain(lat)}, ${plain(lng)}`;
};

const samePlace = (a: string, b: string) => a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();

/** The address was changed and its pin wasn't: somebody has to say whether the pin stays. `pinFor`: the address the pin was given for, '' before there was one. */
export const pinInDoubt = ({value, pin, pinFor}: {value: string; pin: string; pinFor: string}): boolean =>
  Boolean(pin.trim() && pinFor.trim() && value.trim()) && !samePlace(value, pinFor);

export const MAP_ORIGIN = 'https://www.openstreetmap.org';

/** The map itself, for a frame: about 600 m across, the pin in the middle. */
export function mapFrameUrl({lat, lng}: Pin): string {
  const [up, side] = [0.0025, 0.004];
  const box = [lng - side, lat - up, lng + side, lat + up].map(n => n.toFixed(6)).join(',');
  return `${MAP_ORIGIN}/export/embed.html?${new URLSearchParams({bbox: box, layer: 'mapnik', marker: `${lat.toFixed(6)},${lng.toFixed(6)}`})}`;
}

/** "Open in maps": the pin, else a search for the address. A phone opens its maps app. */
export const mapsLink = (address: string, pin?: Pin | null): string =>
  `https://www.google.com/maps/search/?${new URLSearchParams({api: '1', query: pin ? pinText(pin).replace(' ', '') : address})}`;

/** Lets THIS page show the map in a frame. Call it in the page's frontmatter: the rest of the site's policy stays as it is. */
export function allowMap(csp: {insertDirective: (directive: `frame-src ${string}`) => void} | undefined, places: readonly {kind: string}[]): void {
  if (places.some(p => p.kind === 'IN_PERSON')) csp?.insertDirective(`frame-src ${MAP_ORIGIN}`);
}
