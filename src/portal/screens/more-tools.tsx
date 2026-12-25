import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef} from 'react';

import {type Extra, EXTRA_WORDS, EXTRAS} from '../../lib/extras';
import {bookingApi} from '../booking-api';
import {extrasQuery} from '../queries';
import {Card, ErrorNote, LoadingBlock, Switch, useToast} from '../ui';

/** Booking settings › More tools: the bigger ones, off until the owner wants them. Off hides the screens and deletes nothing. */
export function MoreTools({readOnly}: {readOnly: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const extras = useQuery(extrasQuery);
  const place = useRef<HTMLDivElement>(null);
  const loaded = Boolean(extras.data);
  // "More tools" on the Appointments screen links here.
  useEffect(() => {
    if (loaded && window.location.hash === '#more-tools') place.current?.scrollIntoView({block: 'start'});
  }, [loaded]);
  const save = useMutation({
    mutationFn: ({name, on}: {name: Extra; on: boolean}) => bookingApi.setExtra(name, on),
    onSuccess: (data, {name, on}) => {
      queryClient.setQueryData(extrasQuery.queryKey, data);
      toast.success(on ? `${EXTRA_WORDS[name].title}: find it in ${EXTRA_WORDS[name].where}.` : `${EXTRA_WORDS[name].title} is hidden. Nothing was deleted.`);
    },
  });
  const isOn = (name: Extra) => (save.isPending && save.variables.name === name ? save.variables.on : Boolean(extras.data?.on.includes(name)));
  return (
    <div id="more-tools" ref={place}>
      <Card title="More tools" description="Turn on only what you use. Off hides a tool here and deletes nothing; a page of it that is public stays public.">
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
                  description={`${EXTRA_WORDS[name].what}${isOn(name) ? ` Find it in ${EXTRA_WORDS[name].where}.` : ''}`}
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
    </div>
  );
}
