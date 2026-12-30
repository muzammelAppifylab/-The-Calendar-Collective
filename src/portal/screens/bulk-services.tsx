import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import type {AppointmentSummary} from '../../lib/booking';
import {type ServiceAction, type ServicesDone, servicesFor} from '../../lib/bulk-services';
import {bookingApi} from '../booking-api';
import {Button, Notice, useConfirm, useToast} from '../ui';
import type {Bulk} from './bulk-bookings';

const many = (n: number) => `${n} ${n === 1 ? 'appointment' : 'appointments'}`;

type Left = {names: Map<number, string>; skipped: ServicesDone['skipped']} | null;
const BUTTONS: {action: ServiceAction; label: string; variant: 'secondary' | 'danger'}[] = [
  {action: 'publish', label: 'Set to Live', variant: 'secondary'},
  {action: 'draft', label: 'Set to Draft', variant: 'secondary'},
  {action: 'pause', label: 'Pause bookings', variant: 'secondary'},
  {action: 'resume', label: 'Resume bookings', variant: 'secondary'},
  {action: 'delete', label: 'Delete', variant: 'danger'},
];

/** One action on many services: asked first, done, and what the server left alone (`left`). `onAsk`: an action starts. */
export function useServiceAction(onAsk?: () => void) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const [left, setLeft] = useState<Left>(null);
  const run = useMutation({
    mutationFn: (body: {ids: number[]; action: ServiceAction}) => bookingApi.bulkServices(body),
    onSettled: () => queryClient.invalidateQueries({queryKey: ['appointments']}),
  });
  const ask = (rows: AppointmentSummary[], action: ServiceAction, onDone?: () => void) => {
    onAsk?.();
    const n = many(rows.length);
    const paused = rows.filter(a => a.paused).length;
    const still = !paused ? '' : paused === rows.length ? (paused === 1 ? ' It is paused, so it takes no bookings until you resume it.' : ' They are paused, so they take no bookings until you resume them.') : ` ${paused} of them ${paused === 1 ? 'is paused and stays' : 'are paused and stay'} so: resume ${paused === 1 ? 'it' : 'them'} to take bookings.`;
    const text: Record<ServiceAction, {title: string; body: string; label: string; done: string}> = {
      publish: {title: `Set ${n} to Live?`, body: `${rows.length === 1 ? 'Its booking page opens' : 'Their booking pages open'} at once.${still}`, label: 'Set to Live', done: 'Set to Live:'},
      draft: {title: `Set ${n} to Draft?`, body: `${rows.length === 1 ? 'Its booking page closes and nobody can book it' : 'Their booking pages close and nobody can book them'}. Bookings already made stay as they are.`, label: 'Set to Draft', done: 'Set to Draft:'},
      pause: {title: `Pause bookings of ${n}?`, body: 'Clients see that you are not taking bookings right now, until you resume. Bookings already made stay, and you can still book for a client. To add your own words or a day to resume, pause one appointment at a time.', label: 'Pause bookings', done: 'Paused:'},
      resume: {title: `Resume bookings of ${n}?`, body: `Clients can book ${rows.length === 1 ? 'it' : 'them'} again at once.`, label: 'Resume bookings', done: 'Resumed:'},
      delete: {title: `Delete ${n}?`, body: `${rows.length === 1 ? 'It is' : 'They are'} removed for good. One with bookings can’t be deleted: it is left as it is.`, label: `Delete ${n}`, done: 'Deleted:'},
    };
    let answer: ServicesDone | null = null;
    void confirm({
      title: text[action].title,
      body: text[action].body,
      confirmLabel: text[action].label,
      pendingLabel: 'Working…',
      tone: action === 'delete' ? undefined : 'primary',
      action: async () => {
        answer = await run.mutateAsync({ids: rows.map(a => a.id), action});
      },
    }).then(ok => {
      if (!ok || !answer) return;
      if (answer.done.length) toast.success(`${text[action].done} ${many(answer.done.length)}.`);
      setLeft(answer.skipped.length ? {names: new Map(rows.map(a => [a.id, a.title])), skipped: answer.skipped} : null);
      onDone?.();
    });
  };
  return {ask, left, forget: () => setLeft(null)};
}
export type ServiceDo = ReturnType<typeof useServiceAction>;

/** The bar while choosing: each button is for those it changes, and is there only when it changes one. */
export function ServicesBar({bulk, act}: {bulk: Bulk<AppointmentSummary>; act: ServiceDo}) {
  const {picked} = bulk;
  return (
    <div className="bulk-bar" role="group" aria-label="Chosen appointments">
      <p role="status">
        <span className="num">{picked.length}</span> chosen{bulk.full ? ', the most at once' : ''}
      </p>
      {bulk.all && (
        <Button size="sm" variant="ghost" onClick={bulk.all}>
          {bulk.allText}
        </Button>
      )}
      {BUTTONS.map(({action, label, variant}) => {
        const rows = servicesFor(picked, action);
        return rows.length ? (
          <Button key={action} size="sm" variant={variant} onClick={() => act.ask(rows, action, bulk.clear)}>
            {rows.length < picked.length ? `${label} (${rows.length})` : label}
          </Button>
        ) : null;
      })}
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          act.forget();
          bulk.stop();
        }}>
        Done
      </Button>
    </div>
  );
}

/** What the last action left alone, and why. */
export function ServicesLeft({left, onDismiss}: {left: Left; onDismiss: () => void}) {
  if (!left) return null;
  return (
    <Notice tone="warning" title={`${many(left.skipped.length)} left as ${left.skipped.length === 1 ? 'it was' : 'they were'}`}
      action={
        <Button size="sm" variant="ghost" onClick={onDismiss}>
          Dismiss
        </Button>
      }>
      <ul className="bulk-left">
        {left.skipped.map(s => (
          <li key={s.id}>
            {left.names.get(s.id) ?? `Appointment ${s.id}`}: {s.reason}
          </li>
        ))}
      </ul>
    </Notice>
  );
}
