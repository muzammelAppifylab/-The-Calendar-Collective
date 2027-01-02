import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {type TextReminders, textProblem} from '../../lib/text-reminders';
import {bookingApi} from '../booking-api';
import {textRemindersQuery} from '../queries';
import {useMe, when} from '../shared';
import {Card, ErrorNote, FormGroup, LoadingBlock, Notice, Switch, useToast} from '../ui';

/** Text reminders (a card under the booking emails, `/site-api/text-reminders`): one switch; the keys are site secrets. */
const WHAT: Record<TextReminders['keys'][number]['name'], string> = {
  TWILIO_ACCOUNT_SID: 'your Account SID, under Account Info in the Twilio Console; it starts with AC',
  TWILIO_AUTH_TOKEN: 'your Auth Token, under Account Info in the Twilio Console',
  TWILIO_FROM: 'the Twilio number that sends, like +447700900123',
};

export function TextRemindersCard() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const me = useMe().data;
  const abilities = me?.abilities;
  const canManage = Boolean(abilities?.manageBookingSettings);
  const {data, error} = useQuery({...textRemindersQuery, enabled: canManage || Boolean(abilities?.seeSetup)});
  const turn = useMutation({
    mutationFn: (on: boolean) => bookingApi.textRemindersOn(on),
    onSuccess: next => {
      queryClient.setQueryData(textRemindersQuery.queryKey, next);
      toast.success(next.on ? 'Text reminders are on.' : 'Text reminders are off.');
    },
    onError: e => toast.danger(e.message),
  });
  // A host who only looks after their own appointments has nothing to set here.
  if (!canManage && !abilities?.seeSetup) return null;
  const wrong = data?.keys.filter(k => k.state !== 'ready') ?? [];
  // Never set up: one line until somebody wants it. Once a key is wrong or the texts are on, it is all in view.
  const untouched = Boolean(data && !data.on && data.keys.length > 0 && data.keys.every(k => k.state === 'missing'));
  const keys = (
    <Notice tone={data?.on || wrong.some(k => k.state === 'invalid') ? 'warning' : 'info'} title="Add your Twilio keys first">
      Texts go through your own Twilio account, and Twilio charges you for each one. Open this app’s Secrets page in the dashboard where you manage this site and save:{' '}
      {wrong.map((k, i) => (
        <span key={k.name}>
          {i > 0 && '; '}
          <code>{k.name}</code> ({WHAT[k.name]}
          {k.state === 'invalid' && '; what is there now doesn’t look right'})
        </span>
      ))}
      . Never paste them anywhere else.
    </Notice>
  );
  return (
    <Card title="Text reminders" description="Clients can tick “Text me a reminder” when they book. The text goes out together with their reminder email.">
      {error && !data ? (
        <ErrorNote error={error} />
      ) : !data ? (
        <LoadingBlock rows={2} />
      ) : (
        <div className="form-stack">
          {/* The keys are kept where only the owner of the site can open them. */}
          {wrong.length > 0 && !me?.viewer.platformOwner && (
            <Notice tone={data.on ? 'warning' : 'info'} title="Not set up yet">
              Texts are sent with the site owner’s own Twilio account. Ask the owner to open this screen: it says which keys to add. Then you can turn them on here.
            </Notice>
          )}
          {wrong.length > 0 && me?.viewer.platformOwner && (untouched ? <FormGroup title="Set up text reminders" summary="Needs your own Twilio account, which charges you for each text.">{keys}</FormGroup> : keys)}
          {data.on && !data.reminds && (
            <Notice tone="warning" title="No reminder to go with">
              Your clients get no reminder email before their booking, so they get no text either. Add a reminder email above.
            </Notice>
          )}
          {data.on && data.problem && (
            <Notice tone="warning" title={`A text did not go out (${when(data.problem.at)})`}>
              {textProblem(data.problem.code)}
            </Notice>
          )}
          {!(untouched && me?.viewer.platformOwner) && (
            <Switch
              label="Offer text reminders"
              description="In Twilio, allow only the countries your clients live in. Clients who answer STOP get no more texts: Twilio sees to that."
              checked={data.on}
              pending={turn.isPending}
              disabled={!canManage || (!data.on && wrong.length > 0)}
              onChange={next => turn.mutate(next)}
            />
          )}
        </div>
      )}
    </Card>
  );
}
