/**
 * BROWSER: a time kept for somebody from the waiting list (src/server/waitlist.ts). Its link ends in `#held=<token>.<until>`:
 * the part after `#` never reaches a server. This tab remembers it, so signing in or a reload doesn't lose the time.
 */
export interface HeldTime {
  token: string;
  /** The time it is for, as the times are listed. */
  start: string;
  /** Milliseconds; the server decides, this only shows it. */
  until: number;
}

const key = (slug: string) => `held-time:${slug}`;

/** From the address (then taken out of it), else what this tab kept. BEFORE anything rewrites the address. `chosen`: the time a reload brings back. */
export function takeHeld(slug: string, chosen: string | null = null): HeldTime | null {
  const at = new URLSearchParams(window.location.search);
  const time = new Date(at.get('time') ?? at.get('start') ?? chosen ?? '');
  const start = Number.isNaN(time.getTime()) ? null : time.toISOString();
  const [, token, until] = /^#held=([A-Za-z0-9_-]{20,100})\.(\d{13})$/.exec(window.location.hash) ?? [];
  try {
    if (token && start) {
      const held = {token, start, until: Number(until)};
      history.replaceState(history.state, '', `${window.location.pathname}${window.location.search}`);
      sessionStorage.setItem(key(slug), JSON.stringify(held));
      return held.until > Date.now() ? held : null;
    }
    const kept = JSON.parse(sessionStorage.getItem(key(slug)) ?? 'null') as HeldTime | null;
    return kept && kept.start === start && kept.until > Date.now() ? kept : null;
  } catch {
    return token && start ? {token, start, until: Number(until)} : null;
  }
}

export function forgetHeld(slug: string): void {
  try {
    sessionStorage.removeItem(key(slug));
  } catch {
    // Nothing kept.
  }
}
