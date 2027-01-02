import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {type Extra, EXTRA_WORDS, EXTRAS} from '../../lib/extras';
import type {Abilities} from '../../lib/types';
import {bookingApi} from '../booking-api';
import {extrasQuery} from '../queries';
import {useMe} from '../shared';
import {Card, ErrorNote, LoadingBlock, Switch, useToast} from '../ui';

/** The tools that need more than the right to turn them on: an admin has none of these by default, the owner all. */
const OPENS: Partial<Record<Extra, (a: Abilities) => boolean>> = {
  news: a => a.manageBookings && a.seeBookingEmails,
  webhooks: a => a.manageWebhooks || a.seeWebhooks,
  api: a => a.manageApiKeys,
};

/** Settings › Extra tools: the bigger ones, off until the owner wants them. Off hides the screens and deletes nothing. */
export function MoreTools({readOnly}: {readOnly: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const abilities = useMe().data?.abilities;
  const opens = (name: Extra) => !abilities || (OPENS[name]?.(abilities) ?? true);
  // Settings reads this too and shows its own loading: asking again on mount would send the two round in a circle.
  const extras = useQuery({...extrasQuery, retryOnMount: false});
  const save = useMutation({
    mutationFn: ({name, on}: {name: Extra; on: boolean}) => bookingApi.setExtra(name, on),
    onSuccess: (data, {name, on}) => {
      queryClient.setQueryData(extrasQuery.queryKey, data);
      toast.success(on ? (opens(name) ? `${EXTRA_WORDS[name].title}: find it in ${EXTRA_WORDS[name].where}.` : `${EXTRA_WORDS[name].title} is on. The site owner finds it in ${EXTRA_WORDS[name].where}.`) : `${EXTRA_WORDS[name].title} is hidden. Nothing was deleted.`);
    },
  });
  const isOn = (name: Extra) => (save.isPending && save.variables.name === name ? save.variables.on : Boolean(extras.data?.on.includes(name)));
  return (
    <Card title="Extra tools" description="Turn on only what you use. Off hides a tool here and deletes nothing; a page of it that is public stays public.">
      {extras.error && !extras.data ? (
        <ErrorNote error={extras.error} />
      ) : !extras.data ? (
        <LoadingBlock rows={EXTRAS.length} />
      ) : (
        <div className="bs-rows">
          {EXTRAS.map(name => (
            <div className="bs-row" key={name}>
              <Switch
                label={EXTRA_WORDS[name].title}
                description={`${EXTRA_WORDS[name].what}${!opens(name) ? ' Only the site owner can open it, unless they give your role that right.' : isOn(name) ? ` Find it in ${EXTRA_WORDS[name].where}.` : ''}`}
                checked={isOn(name)}
                pending={save.isPending && save.variables.name === name}
                disabled={readOnly || save.isPending}
                onChange={on => save.mutate({name, on})}
              />
            </div>
          ))}
          {save.error && <ErrorNote error={save.error} title="Not saved" />}
        </div>
      )}
    </Card>
  );
}
