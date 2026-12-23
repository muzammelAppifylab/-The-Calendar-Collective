import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {copyText} from '../booking-shared';
import type {CalendarConnection} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {googleCalendarQuery} from '../queries';
import {ago, useMe} from '../shared';
import {Badge, Button, Card, ErrorNote, Field, LoadingBlock, Notice, useConfirm, useForm, useToast} from '../ui';

/**
 * A host's Google calendar, on the Availability screen (`/site-api/calendars`). Three states: the owner hasn't added the
 * site's key yet (how to, for the owner), ready to connect (share, then type the address), connected. No Google
 * sign-in: the host shares their calendar with the site's own address.
 */

const PROBLEMS = {
  key: 'Google no longer accepts this site’s key, so new events in this calendar don’t block bookings. The site’s owner needs to add a new key.',
  api_off: 'The Google Calendar API is turned off in the Google project this site’s key is from. The site’s owner can turn it on there.',
  not_shared: 'Google no longer shows us this calendar, so new events in it don’t block bookings. Share it with the address below again, then press Check again.',
} as const;

/** What the owner does once, before anyone can connect. */
function TurnOn({connection, owner}: {connection: CalendarConnection; owner: boolean}) {
  if (!owner) return <p className="muted">Google Calendar isn’t turned on for this site yet. The site’s owner can turn it on from this screen.</p>;
  return (
    <div className="form-stack">
      {connection.state === 'invalid' && (
        <Notice tone="warning" title="The key doesn’t look right">
          Paste the whole file Google gave you into <code>{connection.secretName}</code>, from the first {'{'} to the last {'}'}.
        </Notice>
      )}
      <ol className="calendar-steps">
        <li>
          In the{' '}
          <a href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com" target="_blank" rel="noopener noreferrer">
            Google Cloud console
          </a>
          , make a project and turn on the Google Calendar API.
        </li>
        <li>
          Under{' '}
          <a href="https://console.cloud.google.com/iam-admin/serviceaccounts" target="_blank" rel="noopener noreferrer">
            Service accounts
          </a>
          , create one. Open it, then Keys, Add key, JSON. A file downloads.
        </li>
        <li>
          On this app’s Secrets page in your EzyStudio dashboard, add <code>{connection.secretName}</code> and paste everything in that file. Never paste it anywhere else.
        </li>
      </ol>
      <p className="muted">You do this once. Then each host connects their own calendar here.</p>
    </div>
  );
}

function ShareWith({address}: {address: string}) {
  const toast = useToast();
  const copy = async () => {
    if (await copyText(address)) toast.success('Address copied.');
    else toast.danger('Copy did not work. Select the address and copy it.');
  };
  return (
    <>
      <Field
        id="f-calendar-share"
        label="1. Share your calendar with this address"
        hint="In Google Calendar on a computer: Settings, your calendar, “Shared with”, add this address and choose “Make changes and see event details”.">
        <input id="f-calendar-share" value={address} readOnly onFocus={event => event.currentTarget.select()} aria-describedby="f-calendar-share-hint" />
      </Field>
      <div>
        <Button size="sm" variant="secondary" icon="copy" onClick={() => void copy()}>
          Copy address
        </Button>
      </div>
    </>
  );
}

export function GoogleCalendarCard({hostId, readOnly}: {hostId: number | null; readOnly: boolean}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const me = useMe();
  const query = useQuery(googleCalendarQuery(hostId));
  const form = useForm({calendarId: ''}, {calendarId: [v => (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim()) ? null : 'Enter your Google address, like name@gmail.com.')]});
  const keep = (data: CalendarConnection) => queryClient.setQueryData(googleCalendarQuery(hostId).queryKey, data);
  const connect = useMutation({
    mutationFn: (calendarId: string) => bookingApi.connectCalendar({calendarId, ...(hostId ? {hostId} : {})}),
    onSuccess: data => {
      keep(data);
      form.reset({calendarId: ''});
      toast.success('Your Google calendar is up to date here.');
    },
    onError: error => {
      if (error instanceof ApiError) form.setServerErrors(error.fields);
    },
  });
  const disconnect = useMutation({mutationFn: () => bookingApi.disconnectCalendar(hostId ?? undefined), onSuccess: keep});

  const data = query.data;
  const calendar = data?.calendar;
  // One field's own message already says it.
  const shownError = connect.error && !(connect.error instanceof ApiError && Object.keys(connect.error.fields).length) ? connect.error : null;
  return (
    <Card
      title="Google Calendar"
      description="What is in the calendar blocks bookings, and each booking is written into it."
      actions={calendar ? <Badge tone={calendar.problem ? 'warning' : 'success'}>{calendar.problem ? 'Needs attention' : 'Connected'}</Badge> : undefined}>
      {query.isPending ? (
        <LoadingBlock rows={2} />
      ) : query.error ? (
        <ErrorNote error={query.error} title="Google Calendar could not load" />
      ) : !data ? null : calendar ? (
        <div className="form-stack">
          {calendar.problem && (
            <Notice tone="warning" title="This calendar can’t be read right now">
              {PROBLEMS[calendar.problem]}
            </Notice>
          )}
          {!calendar.problem && !calendar.canWrite && (
            <Notice tone="info" title="Bookings aren’t written into this calendar">
              It is shared with us to look at only. To see bookings in it, choose “Make changes and see event details” in its sharing settings, then press Check again.
            </Notice>
          )}
          <p>
            <strong className="calendar-id">{calendar.calendarId}</strong>
            <br />
            <span className="muted">{calendar.syncedAt ? `Last read ${ago(calendar.syncedAt)}. Read again every 15 minutes, and whenever somebody books.` : 'Not read yet.'}</span>
          </p>
          <p className="muted">Move or cancel a booking here, not in Google Calendar: the client only hears about changes made here. An event marked “Free” in Google doesn’t block bookings.</p>
          {(calendar.problem === 'not_shared' || form.error('calendarId') || (!calendar.problem && !calendar.canWrite)) && data.shareWith && <ShareWith address={data.shareWith} />}
          {shownError && <ErrorNote error={shownError} title="Not checked" />}
          {form.error('calendarId') && <Notice tone="danger" title="Google won’t show us this calendar">Check that it is still shared with the address above.</Notice>}
          {!readOnly && (
            <div className="form-actions">
              <Button size="sm" variant="secondary" icon="refresh" pending={connect.isPending} pendingLabel="Checking…" onClick={() => connect.mutate(calendar.calendarId)}>
                Check again
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void confirm({
                    title: 'Disconnect this calendar?',
                    body: 'What is in it no longer blocks bookings. Bookings already written into it stay there until you delete them in Google.',
                    confirmLabel: 'Disconnect',
                    pendingLabel: 'Disconnecting…',
                    action: () => disconnect.mutateAsync(),
                  }).then(ok => ok && toast.success('Calendar disconnected.'))
                }>
                Disconnect
              </Button>
            </div>
          )}
        </div>
      ) : data.state !== 'ready' ? (
        <TurnOn connection={data} owner={Boolean(me.data?.abilities.manageBookingSettings)} />
      ) : readOnly ? (
        <p className="muted">No calendar connected.</p>
      ) : (
        <form className="form-stack" onSubmit={form.submit(v => connect.mutate(v.calendarId.trim()))} noValidate>
          <ShareWith address={data.shareWith!} />
          <Field
            id="f-calendarId"
            label="2. Your Google address"
            error={form.error('calendarId')}
            hint="For another calendar than your main one, its Calendar ID, from the same settings page under “Integrate calendar”.">
            <input {...form.field('calendarId')} type="email" autoComplete="off" maxLength={254} placeholder="name@gmail.com" />
          </Field>
          {shownError && <ErrorNote error={shownError} title="Not connected" />}
          <div>
            <Button type="submit" pending={connect.isPending} pendingLabel="Connecting…">
              Connect calendar
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
