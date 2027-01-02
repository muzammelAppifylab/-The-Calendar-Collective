import {env} from 'cloudflare:workers';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {config} from '../src/platform/config';
import {sendNotice} from '../src/server/booking-notices';

/** A booking email where the site has no Site Key: forgotten in a checkout and the Preview, kept for later on the live site. */
describe('a booking email without a Site Key', () => {
  const site = env as unknown as Record<string, unknown>;
  const before = {key: site.SITE_KEY, node: process.env.NODE_ENV};
  const letter = {to: 'maya@example.com', subject: 'You are booked', text: 'See you on Monday.', key: 'no-key-test'} as Parameters<typeof sendNotice>[0];
  beforeEach(() => {
    delete site.SITE_KEY;
    process.env.NODE_ENV = 'production';
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (before.key === undefined) delete site.SITE_KEY;
    else site.SITE_KEY = before.key;
    process.env.NODE_ENV = before.node;
  });

  it('counts as sent where nobody waits for it', async () => {
    vi.spyOn(config, 'production', 'get').mockReturnValue(false);
    await expect(sendNotice(letter)).resolves.toBeUndefined();
  });
  it('is not counted as sent on the live site, so it is tried again', async () => {
    vi.spyOn(config, 'production', 'get').mockReturnValue(true);
    await expect(sendNotice(letter)).rejects.toThrow();
  });
});
