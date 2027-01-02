import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {copyText} from '../booking-shared';
import {BOOKING_LIMITS as L, type CalendarConnection, type HostCalendar} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {hostCalendarsQuery} from '../queries';
import {ago, useMe} from '../shared';
import {Badge, Button, Card, Checkbox, Drawer, ErrorNote, Field, FormGroup, LoadingBlock, Notice, useConfirm, useForm, useToast} from '../ui';

/**
 * A host's calendars, on the Availability screen (`/site-api/calendars`): up to five, Google ones shared with the site's own
 * address (no Google sign-in) and links that are only read. One of them takes the bookings; each blocks their time or not,
 * and says for which services. Before the owner added the site's Google key only links can be connected.
 */

const PROBLEMS: Record<NonNullable<HostCalendar['problem']>, string> = {
  key: 'Google no longer accepts this site’s key, so new events in this calendar don’t block bookings. The site’s owner needs to add a new key.',
  api_off: 'The Google Calendar API is turned off in the Google project this site’s key is from. The site’s owner can turn it on there.',
  not_shared: 'Google no longer shows us this calendar, so new events in it don’t block bookings. Share it with the address below again, then press Read now.',
  link_gone: 'This link doesn’t open the calendar any more, so new events in it don’t block bookings. Copy a new link from its settings, connect that, and disconnect this one.',
  link_bad: 'This link no longer gives a calendar, so new events in it don’t block bookings. Copy a new link from its settings, connect that, and disconnect this one.',
  link_big: 'This calendar is too big to read now, so new events in it don’t block bookings. Remove old events from it, or connect a smaller one.',
};
const PROVIDERS: Record<NonNullable<HostCalendar['provider']>, string> = {google: 'Google Calendar', icloud: 'iCloud', outlook: 'Outlook', fastmail: 'Fastmail', proton: 'Proton Calendar'};
const nameOf = (cal: HostCalendar) => cal.label || cal.calendarId || (cal.provider ? `${PROVIDERS[cal.provider]} link` : 'Calendar link');
/** An error with no field of its own. */
const general = (error: Error | null) => (error && !(error instanceof ApiError && Object.keys(error.fields).length) ? error : null);

/** What the owner does once, before anyone can connect. */
function TurnOn({connection, owner}: {connection: CalendarConnection; owner: boolean}) {
  if (!owner) return <p className="muted">Google Calendar isn’t turned on for this site yet. The site’s owner can turn it on from this screen. A private calendar link works without it.</p>;
  return (
    <FormGroup title="Set up Google Calendar" summary="Once for the whole site, about ten minutes. It also puts new bookings into the calendar." invalid={connection.state === 'invalid'}>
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
            On this app’s Secrets page in the dashboard where you manage this site, add <code>{connection.secretName}</code> and paste everything in that file. Never paste it anywhere else.
          </li>
        </ol>
        <p className="muted">You do this once. Then each host connects the calendar of the address they sign in with here. Any other calendar, you or an admin connect for them.</p>
      </div>
    </FormGroup>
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

type Connected = (data: CalendarConnection) => void;

/** `own`: the address filled in, when only that one can be connected. */
function GoogleDrawer({open, onClose, hostId, shareWith, anyAddress, own, onDone}: {open: boolean; onClose: () => void; hostId: number | null; shareWith: string; anyAddress: boolean; own: string; onDone: Connected}) {
  const toast = useToast();
  const form = useForm({calendarId: own}, {calendarId: [v => (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim()) ? null : 'Enter your Google address, like name@gmail.com.')]});
  const connect = useMutation({
    mutationFn: (calendarId: string) => bookingApi.connectCalendar({calendarId, ...(hostId ? {hostId} : {})}),
    onSuccess: data => {
      onDone(data);
      form.reset({calendarId: own});
      toast.success('Calendar connected.');
      onClose();
    },
    onError: error => {
      if (error instanceof ApiError) form.setServerErrors(error.fields);
    },
  });
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Connect a Google calendar"
      description="No Google sign-in: you share the calendar with this site’s own address."
      onSubmit={form.submit(v => connect.mutate(v.calendarId.trim()))}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={connect.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={connect.isPending} pendingLabel="Connecting…">
            Connect calendar
          </Button>
        </>
      }>
      <div className="form-stack">
        <ShareWith address={shareWith} />
        <Field
          id="f-calendarId"
          label="2. Your Google address"
          error={form.error('calendarId')}
          hint={
            anyAddress
              ? 'For another calendar than the main one, its Calendar ID, from the same settings page under “Integrate calendar”.'
              : 'Only the calendar of the address this host signs in with. The site’s owner or an admin can connect another one.'
          }>
          <input {...form.field('calendarId')} type="email" autoComplete="off" maxLength={254} placeholder="name@gmail.com" />
        </Field>
        {general(connect.error) && <ErrorNote error={connect.error!} title="Not connected" />}
      </div>
    </Drawer>
  );
}

function LinkDrawer({open, onClose, hostId, onDone}: {open: boolean; onClose: () => void; hostId: number | null; onDone: Connected}) {
  const toast = useToast();
  const form = useForm({link: '', label: ''}, {link: [v => (/^(https|webcals?):\/\/\S+$/i.test(v.trim()) ? null : 'Paste the whole link. It starts with https:// or webcal://.')]});
  const connect = useMutation({
    mutationFn: (v: {link: string; label: string}) => bookingApi.connectCalendarLink({...v, ...(hostId ? {hostId} : {})}),
    onSuccess: data => {
      onDone(data);
      form.reset({link: '', label: ''});
      toast.success('Calendar connected.');
      onClose();
    },
    onError: error => {
      if (error instanceof ApiError) form.setServerErrors(error.fields);
    },
  });
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Connect a calendar with a link"
      description="For iCloud, Outlook, Fastmail, Proton or Google. What is in it blocks bookings; nothing is written into it."
      onSubmit={form.submit(v => connect.mutate({link: v.link.trim(), label: v.label.trim()}))}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={connect.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={connect.isPending} pendingLabel="Reading it…">
            Connect calendar
          </Button>
        </>
      }>
      <div className="form-stack">
        <Field id="f-link" label="Calendar link" error={form.error('link')} hint="It opens your calendar for anybody who has it, so we never show it again. In your calendar’s settings, look for “secret address”, “public calendar”, “publish” or “share by link”, and copy the ICS link.">
          <input {...form.field('link')} type="url" autoComplete="off" spellCheck={false} maxLength={1000} placeholder="https://" />
        </Field>
        <Field id="f-label" label="Name" optional error={form.error('label')} hint="Like “Family”. Clients never see it; the site’s admins can.">
          <input {...form.field('label')} maxLength={L.calendarLabel} autoComplete="off" />
        </Field>
        <p className="muted">It is read again every 15 minutes. The calendar itself may take longer to put a new event in its link: some take hours.</p>
        {general(connect.error) && <ErrorNote error={connect.error!} title="Not connected" />}
      </div>
    </Drawer>
  );
}

/** What one calendar does. Saved together. */
function SettingsDrawer({calendar, services, mayCancel, onClose, onDone}: {calendar: HostCalendar; services: CalendarConnection['services']; mayCancel: boolean; onClose: () => void; onDone: Connected}) {
  const confirm = useConfirm();
  const toast = useToast();
  const form = useForm({label: calendar.label}, {});
  const [blocks, setBlocks] = useState(calendar.blocks);
  const [adds, setAdds] = useState(calendar.addsBookings);
  const [cancels, setCancels] = useState(calendar.cancelOnDelete);
  const [skips, setSkips] = useState<number[]>(calendar.skips);
  const save = useMutation({
    mutationFn: bookingApi.updateCalendar,
    onSuccess: data => {
      onDone(data);
      toast.success('Calendar saved.');
      onClose();
    },
    onError: error => {
      if (error instanceof ApiError) form.setServerErrors(error.fields);
    },
  });
  const disconnect = useMutation({mutationFn: () => bookingApi.disconnectCalendar(calendar.id), onSuccess: onDone});
  const google = calendar.kind === 'GOOGLE';
  return (
    <Drawer
      open
      onClose={onClose}
      title={nameOf(calendar)}
      description="What this calendar does."
      onSubmit={form.submit(v =>
        save.mutate({
          id: calendar.id,
          label: v.label.trim(),
          blocks,
          skips,
          ...(google && adds !== calendar.addsBookings ? {addsBookings: adds} : {}),
          ...(google && cancels !== calendar.cancelOnDelete ? {cancelOnDelete: adds && cancels} : {}),
        })
      )}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={save.isPending} pendingLabel="Saving…">
            Save
          </Button>
        </>
      }>
      <div className="form-stack">
        <Field id="f-label" label="Name" optional error={form.error('label')} hint="Like “Family” or “Work”. Clients never see it; the site’s admins can.">
          <input {...form.field('label')} maxLength={L.calendarLabel} autoComplete="off" />
        </Field>
        <Checkbox label="Block my times" description="Nobody can book you while something is in this calendar." checked={blocks} onChange={setBlocks} />
        {blocks && services.length > 1 && (
          <div className="appt-form">
            <fieldset className="form-section">
              <legend>Services it blocks</legend>
              <div className="limit-services">
                {services.map(s => (
                  <Checkbox key={s.id} label={s.title} checked={!skips.includes(s.id)} onChange={on => setSkips(current => (on ? current.filter(id => id !== s.id) : [...current, s.id]))} />
                ))}
              </div>
            </fieldset>
          </div>
        )}
        {google && (
          <Checkbox
            label="Add bookings here"
            description={
              calendar.canWrite || calendar.addsBookings
                ? 'Each booking is written into this calendar, and into no other. Bookings still to come move here.'
                : 'It is shared with us to look at only. Choose “Make changes and see event details” in its sharing settings, then press Read now.'
            }
            checked={adds}
            disabled={!calendar.canWrite && !calendar.addsBookings}
            onChange={setAdds}
          />
        )}
        {google && adds && (calendar.canWrite || calendar.cancelOnDelete) && (
          <Checkbox
            label="Deleting an entry cancels the booking"
            description="When you delete a booking’s entry in Google, the booking is cancelled within 15 minutes and the client is told. A paid booking is marked as a refund you owe. Moving the entry to a calendar that isn’t connected here counts as deleting it."
            checked={cancels}
            disabled={!mayCancel && !calendar.cancelOnDelete}
            onChange={setCancels}
          />
        )}
        {general(save.error) && <ErrorNote error={save.error!} title="Not saved" />}
        <div>
          <Button
            size="sm"
            variant="ghost"
            icon="trash"
            onClick={() =>
              void confirm({
                title: 'Disconnect this calendar?',
                body: google ? 'What is in it no longer blocks bookings. Bookings already written into it stay there until you delete them in Google.' : 'What is in it no longer blocks bookings, and we forget its link.',
                confirmLabel: 'Disconnect',
                pendingLabel: 'Disconnecting…',
                action: () => disconnect.mutateAsync(),
              }).then(ok => {
                if (!ok) return;
                toast.success('Calendar disconnected.');
                onClose();
              })
            }>
            Disconnect
          </Button>
        </div>
      </div>
    </Drawer>
  );
}

const doing = (cal: HostCalendar, services: CalendarConnection['services']) => {
  const skipped = services.filter(s => cal.skips.includes(s.id)).length;
  return [
    !cal.blocks ? 'Doesn’t block bookings' : skipped ? `Blocks bookings, but not for ${skipped === 1 ? '1 service' : `${skipped} services`}` : 'Blocks bookings',
    cal.addsBookings && 'bookings are added here',
    cal.cancelOnDelete && 'deleting an entry cancels the booking',
  ]
    .filter(Boolean)
    .join(', ');
};

function CalendarItem({calendar, data, readOnly, onOpen, onDone}: {calendar: HostCalendar; data: CalendarConnection; readOnly: boolean; onOpen: () => void; onDone: Connected}) {
  const toast = useToast();
  const again = useMutation({
    mutationFn: () => bookingApi.readCalendar(calendar.id),
    onSuccess: next => {
      onDone(next);
      if (!next.calendars.find(c => c.id === calendar.id)?.problem) toast.success('Calendar read.');
    },
  });
  const seen = useMutation({mutationFn: () => bookingApi.updateCalendar({id: calendar.id, cancelOnDelete: false}), onSuccess: onDone});
  const title = nameOf(calendar);
  return (
    <li className="calendar-item">
      <div className="calendar-item-head">
        <div className="calendar-item-text">
          <strong className="calendar-id">{title}</strong> {calendar.problem ? <Badge tone="warning">Needs attention</Badge> : <Badge tone="success">Connected</Badge>}
          <br />
          <span className="muted">
            {calendar.label && calendar.calendarId ? `${calendar.calendarId}. ` : calendar.label && calendar.provider ? `${PROVIDERS[calendar.provider]} link. ` : ''}
            {doing(calendar, data.services)}. {calendar.syncedAt ? `Last read ${ago(calendar.syncedAt)}.` : 'Not read yet.'}
          </span>
        </div>
        {!readOnly && (
          <div className="calendar-item-actions">
            <Button size="sm" variant="ghost" icon="refresh" pending={again.isPending} pendingLabel="Reading…" onClick={() => again.mutate()} aria-label={`Read ${title} now`}>
              Read now
            </Button>
            <Button size="sm" variant="secondary" onClick={onOpen} aria-label={`Settings of ${title}`}>
              Settings
            </Button>
          </div>
        )}
      </div>
      {calendar.vanished !== null && (
        <Notice tone="warning" title={`${calendar.vanished} bookings’ entries disappeared at once`}>
          <p>That looks like an accident, so no booking was cancelled, and deleting an entry no longer cancels one. Cancel here what you did mean to. To use it again, turn it on in this calendar’s settings: the entries are then written again.</p>
          {!readOnly && (
            <div className="calendar-item-actions">
              <Button size="sm" variant="secondary" pending={seen.isPending} pendingLabel="Saving…" onClick={() => seen.mutate()}>
                OK, I have seen it
              </Button>
            </div>
          )}
        </Notice>
      )}
      {calendar.problem && (
        <Notice tone="warning" title="This calendar can’t be read right now">
          {PROBLEMS[calendar.problem]}
        </Notice>
      )}
      {!calendar.problem && calendar.addsBookings && !calendar.canWrite && (
        <Notice tone="info" title="Bookings aren’t written into this calendar">
          It is shared with us to look at only. To see bookings in it, choose “Make changes and see event details” in its sharing settings, then press Read now.
        </Notice>
      )}
      {calendar.unread > 0 && <p className="muted">{calendar.unread === 1 ? 'One event in it' : `${calendar.unread} events in it`} couldn’t be understood, so {calendar.unread === 1 ? 'it doesn’t' : 'they don’t'} block bookings. Add time off for those.</p>}
      {(calendar.problem === 'not_shared' || (!calendar.problem && calendar.addsBookings && !calendar.canWrite)) && data.shareWith && !readOnly && <ShareWith address={data.shareWith} />}
      {again.error && <ErrorNote error={again.error} title="Not read" />}
      {seen.error && <ErrorNote error={seen.error} title="Not saved" />}
    </li>
  );
}

export function HostCalendarsCard({hostId, readOnly}: {hostId: number | null; readOnly: boolean}) {
  const queryClient = useQueryClient();
  const me = useMe();
  const query = useQuery(hostCalendarsQuery(hostId));
  const [open, setOpen] = useState<'google' | 'link' | number | null>(null);
  const keep = (data: CalendarConnection) => queryClient.setQueryData(hostCalendarsQuery(hostId).queryKey, data);
  const data = query.data;
  const calendars = data?.calendars ?? [];
  const chosen = typeof open === 'number' ? calendars.find(c => c.id === open) : undefined;
  const googles = calendars.filter(c => c.kind === 'GOOGLE');
  const abilities = me.data?.abilities;
  const mayCancel = Boolean(abilities?.manageBookings || (abilities?.manageOwnBookings && (hostId === null || hostId === me.data?.viewer.id)));
  const own = data && !data.anyAddress && (hostId === null || hostId === me.data?.viewer.id) ? (me.data?.viewer.email ?? '') : '';
  const fullUp = calendars.length >= L.calendars;
  return (
    <Card title="Calendars" description="A time that is busy in a connected calendar can’t be booked. New bookings can be added to one Google calendar.">
      {query.isPending ? (
        <LoadingBlock rows={2} />
      ) : query.error ? (
        <ErrorNote error={query.error} title="The calendars could not load" />
      ) : !data ? null : (
        <div className="form-stack">
          {calendars.length > 0 ? (
            <ul className="calendar-list">
              {calendars.map(c => (
                <CalendarItem key={c.id} calendar={c} data={data} readOnly={readOnly} onOpen={() => setOpen(c.id)} onDone={keep} />
              ))}
            </ul>
          ) : (
            <p className="muted">No calendar connected.</p>
          )}
          {googles.length > 0 && !googles.some(c => c.addsBookings) && <p className="muted">New bookings aren’t added to any calendar. To choose one, open its settings.</p>}
          {googles.length > 0 && <p className="muted">Move a booking here, not in Google Calendar: the client only hears about changes made here. An event marked “Free” doesn’t block bookings.</p>}
          {!readOnly && (
            <div className="form-actions">
              {data.state === 'ready' && (
                <Button size="sm" variant="secondary" icon="plus" disabled={fullUp} onClick={() => setOpen('google')}>
                  Connect Google Calendar
                </Button>
              )}
              <Button size="sm" variant="secondary" icon="link" disabled={fullUp} onClick={() => setOpen('link')}>
                Connect with a link
              </Button>
              {fullUp && <span className="muted">{`At most ${L.calendars}. Disconnect one first.`}</span>}
            </div>
          )}
          {data.state !== 'ready' && !readOnly && <TurnOn connection={data} owner={Boolean(me.data?.viewer.platformOwner)} />}
        </div>
      )}
      {!readOnly && data?.shareWith && <GoogleDrawer key={own} open={open === 'google'} onClose={() => setOpen(null)} hostId={hostId} shareWith={data.shareWith} anyAddress={data.anyAddress} own={own} onDone={keep} />}
      {!readOnly && <LinkDrawer open={open === 'link'} onClose={() => setOpen(null)} hostId={hostId} onDone={keep} />}
      {!readOnly && chosen && data && <SettingsDrawer key={chosen.id} calendar={chosen} services={data.services} mayCancel={mayCancel} onClose={() => setOpen(null)} onDone={keep} />}
    </Card>
  );
}
