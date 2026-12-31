import {meetingUsage} from '../platform/meetings';

/** Why a meeting can't start now, in the owner's words; null = it can, or the platform didn't say. */
export async function noRoom(requestUrl: string): Promise<string | null> {
  const usage = await meetingUsage(requestUrl).catch(() => null);
  if (!usage?.ok || (usage.data.available && !usage.data.blocked)) return null;
  return usage.data.blocked === 'trial' || usage.data.blocked === 'needs_app_plan'
    ? 'Online meetings start working once this app is on a paid plan.'
    : 'Online meetings need a meetings package. The owner adds it in the dashboard where they manage this site, under Plugins, Meetings.';
}
