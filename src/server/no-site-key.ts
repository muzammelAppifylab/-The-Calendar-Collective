import {SiteKeyMissing} from '../platform/api';
import {config} from '../platform/config';

/**
 * An email that couldn't go for want of a Site Key counts as sent only where nobody waits for it: a local checkout or
 * the Preview. On the live site the key was lost: the error goes on, so the email is tried again and not forgotten.
 */
export const skippedHere = (error: unknown): boolean => error instanceof SiteKeyMissing && !config.production;
