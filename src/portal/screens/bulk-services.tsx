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
  {action: 'publish', label: 'Publish', variant: 'secondary'},
  {action: 'draft', label: 'Move to drafts', variant: 'secondary'},
  {action: 'pause', label: 'Pause', variant: 'secondary'},
  {action: 'resume', label: 'Resume', variant: 'secondary'},
  {action: 'delete', label: 'Delete', variant: 'danger'},
];

/** One action on many services: asked first, done, and what the server left alone (`left`). */
export function useServiceAction() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const [left, setLeft] = useState<Left>(null);
  const run = useMutation({
    mutationFn: (body: {ids: number[]; action: ServiceAction}) => bookingApi.bulkServices(body),
    onSettled: () => queryClient.invalidateQueries({queryKey: ['appointments']}),
  });
  const ask = (rows: AppointmentSummary[], action: ServiceAction, onDone?: () => void) => {
    const n = many(rows.length);
    const text: Record<ServiceAction, {title: string; body: string; label: string; done: string}> = {
      publish: {title: `Publish ${n}?`, body: 'Their booking pages open at once.', label: 'Publish', done: 'Published'},
      draft: {title: `Move ${n} to drafts?`, body: 'Their booking pages close and nobody can book them. Bookings already made stay as they are.', label: 'Move to drafts', done: 'Moved to drafts:'},
      pause: {title: `Pause bookings of ${n}?`, body: 'Their pages stay up and say you are not taking bookings right now. Bookings already made stay, and you can still book for a client.', label: 'Pause bookings', done: 'Paused'},
      resume: {title: `Resume bookings of ${n}?`, body: 'Clients can book them again at once.', label: 'Resume bookings', done: 'Resumed'},
      delete: {title: `Delete ${n}?`, body: 'They are removed for good. One with bookings can’t be deleted: it is left as it is.', label: `Delete ${n}`, done: 'Deleted'},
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
export function ServicesLeft({left}: {left: Left}) {
  if (!left) return null;
  return (
    <Notice tone="warning" title={`${many(left.skipped.length)} left as ${left.skipped.length === 1 ? 'it was' : 'they were'}`}>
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
