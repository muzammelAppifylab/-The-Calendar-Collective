import {useMutation, useQueryClient} from '@tanstack/react-query';

import {weekdayName} from '../../lib/week';
import {bookingApi} from '../booking-api';
import {bookingSettingsQuery} from '../queries';
import {ErrorNote, Field, Select, useToast} from '../ui';

/** Monday first: the usual one, then the rest in order. */
const DAYS = [1, 2, 3, 4, 5, 6, 0];

/** Settings › Look and words: the day a week starts on, for clients and staff. Applies at once, like a switch. */
export function WeekStartSetting({value, readOnly}: {value: number; readOnly: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const save = useMutation({
    mutationFn: (weekStartsOn: number) => bookingApi.saveSettings({weekStartsOn}),
    onSuccess: data => {
      queryClient.setQueryData(bookingSettingsQuery.queryKey, data);
      // "This week" holds other days now.
      void queryClient.invalidateQueries({queryKey: ['bookings']});
      toast.success(`Saved. Weeks now start on ${weekdayName(data.settings.weekStartsOn)}.`);
    },
  });
  return (
    <div className="form-stack">
      <Field id="week-start" label="Weeks start on" hint="Meeting limits per week always run Monday to Sunday.">
        <Select
          id="week-start"
          aria-describedby="week-start-hint"
          value={String(save.isPending ? save.variables : value)}
          disabled={readOnly || save.isPending}
          onChange={event => save.mutate(Number(event.target.value))}
          options={DAYS.map(day => ({value: String(day), label: weekdayName(day)}))}
        />
      </Field>
      {save.error && <ErrorNote error={save.error} title="Not saved" />}
    </div>
  );
}
