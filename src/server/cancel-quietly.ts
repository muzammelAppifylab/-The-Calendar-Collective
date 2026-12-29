/**
 * "Email the client" in the staff's cancel dialogs (`bookings.cancel_tell_client`). It is kept on the booking by the statement
 * that cancels it, so the emails, their retries and an automation due hours later all follow what was chosen.
 */

/** `emailClient` of a request: true, false, null when it isn't there (the service's own setting decides), 'wrong' for anything else. */
export function emailClientOf(body: unknown): boolean | null | 'wrong' {
  const raw = body && typeof body === 'object' && !Array.isArray(body) ? (body as {emailClient?: unknown}).emailClient : null;
  if (raw === undefined || raw === null) return null;
  return typeof raw === 'boolean' ? raw : 'wrong';
}

export const EMAIL_CLIENT_WRONG = 'Say whether to email the client: true or false.';

/** Staff cancelled it and chose not to tell the client: no email of ours and no automation to them says so. */
export const cancelledQuietly = (b: {status: string; cancelTellClient: boolean | null}): boolean => b.status === 'CANCELLED' && b.cancelTellClient === false;

/** Whether the built-in "Cancelled" email goes to the client: what staff chose, else the service's own setting. */
export const tellsOfCancel = (b: {cancelTellClient: boolean | null; appointment: {notifyCancelled: boolean}}): boolean => b.cancelTellClient ?? b.appointment.notifyCancelled;
