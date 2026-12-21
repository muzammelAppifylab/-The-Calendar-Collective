import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {bookingApi} from '../booking-api';
import {bookingSettingsQuery} from '../queries';
import {useMe} from '../shared';
import {Button, Card, EmptyState, ErrorNote, LoadingBlock, PageHeader, ReadOnlyBadge, Switch, useToast} from '../ui';

/**
 * `/dashboard/booking-settings` (holders of `manageBookingSettings`): the
 * site-wide booking rules. A switch applies at once (PUT /site-api/booking-settings).
 * Layout (after Zapier Settings): the big page title, then a section card per topic with a bold
 * title and a muted line; each setting one row: label + description left, its control right.
 * A viewer with only `seeSetup` (the store demo) sees the settings, their switches off-limits.
 */
export function BookingSettings() {
  const me = useMe();
  const readOnly = Boolean(me.data && !me.data.abilities.manageBookingSettings);
  const queryClient = useQueryClient();
  const toast = useToast();
  const settings = useQuery(bookingSettingsQuery);
  const save = useMutation({
    mutationFn: (guestBookingEnabled: boolean) => bookingApi.saveSettings({guestBookingEnabled}),
    onSuccess: data => {
      queryClient.setQueryData(bookingSettingsQuery.queryKey, data);
      toast.success(data.settings.guestBookingEnabled ? 'Guests can book without an account.' : 'Guests now need an account to book.');
    },
  });
  const guest = save.isPending ? save.variables : settings.data?.settings.guestBookingEnabled;

  return (
    <div className="app-page app-page-narrow screen-booking-settings">
      <PageHeader title="Booking settings" description="Rules for every appointment on this site." actions={readOnly ? <ReadOnlyBadge /> : undefined} />

      <Card title="Who can book" description="Paid appointments always need an account, so the payment has an owner.">
        {settings.error ? (
          <EmptyState
            icon="alert"
            title="The settings could not load"
            action={
              <Button variant="secondary" icon="refresh" onClick={() => void settings.refetch()} pending={settings.isFetching} pendingLabel="Trying…">
                Try again
              </Button>
            }>
            {settings.error.message}
          </EmptyState>
        ) : settings.isPending ? (
          <LoadingBlock rows={1} />
        ) : (
          <div className="bs-rows">
            <div className="bs-row">
              <Switch
                label="Allow guest booking"
                description="On: people can book free appointments with just their name and email. Off: they sign in or create an account first."
                checked={Boolean(guest)}
                pending={save.isPending}
                disabled={readOnly}
                onChange={on => save.mutate(on)}
              />
            </div>
            {save.error && <ErrorNote error={save.error} title="Not saved" />}
          </div>
        )}
      </Card>
    </div>
  );
}
