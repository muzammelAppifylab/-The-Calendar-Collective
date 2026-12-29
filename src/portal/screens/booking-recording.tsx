import {useMutation} from '@tanstack/react-query';
import {useState} from 'react';

import {RecordingPlayer} from '../../components/booking/WatchRecording';
import type {BookingAdminRow} from '../../lib/booking';
import type {RecordingAnswer} from '../../lib/recordings';
import {bookingApi} from '../booking-api';
import {formatDay} from '../booking-shared';
import {Button, Card, ErrorNote} from '../ui';

const wordsOf = (a: RecordingAnswer, canSave: boolean) => {
  const until = a.deletesAfter ? ` It is deleted on ${formatDay(a.deletesAfter)}.` : '';
  switch (a.state) {
    case 'ready':
      return `${canSave ? 'It is ready. Save it to watch it: it then stays with the site’s videos and uses their hours.' : 'It is ready. Somebody who manages this booking has to save it first.'}${until}`;
    case 'failed':
      return `Saving it didn’t work.${canSave ? ' Try again.' : ''}${until}`;
    case 'saving':
      return 'It is being saved. That takes minutes to hours: look again later.';
    case 'not_ready':
      return 'It isn’t ready yet. Look again in a few minutes.';
    case 'gone':
      return 'It is gone. Recordings are deleted 30 days after the meeting, unless they were saved.';
    default:
      return 'Nothing was recorded, or the meeting hasn’t ended yet.';
  }
};

/** In a booking's drawer: its recorded meeting. Asked for only when pressed, and the link is never kept. */
export function BookingRecording({booking: b, canSave}: {booking: BookingAdminRow; canSave: boolean}) {
  const [answer, setAnswer] = useState<RecordingAnswer | null>(null);
  const [lost, setLost] = useState(false);
  const done = (next: RecordingAnswer) => {
    setLost(false);
    setAnswer(next);
  };
  const open = useMutation({mutationFn: () => bookingApi.watchRecording(b.id), onSuccess: done});
  const save = useMutation({mutationFn: () => bookingApi.saveRecording(b.id), onSuccess: done});
  const busy = open.isPending || save.isPending;
  const over = new Date(b.endsAt).getTime() <= Date.now();
  const error = save.error ?? open.error;
  const canStillSave = canSave && (answer?.state === 'ready' || answer?.state === 'failed');
  const playing = answer?.link && !lost ? answer.link : null;
  return (
    <Card title="Recording">
      <div className="form-stack">
        <p className="muted" role="status">
          {lost
            ? 'The video stopped. Open it again.'
            : answer && !playing
              ? wordsOf(answer, canSave)
              : `${over ? 'This meeting was recorded.' : 'This meeting is recorded.'} ${b.recordingFor === 'CLIENT' ? 'The client can watch it too, once it is saved.' : 'Only staff can watch it.'}`}
        </p>
        {error && <ErrorNote error={error} />}
        {playing && <RecordingPlayer link={playing} path={`/site-api/recordings/admin/${b.id}`} title={`Recording of ${b.appointment.title}`} onLost={() => setLost(true)} />}
        {new Date(b.startsAt).getTime() <= Date.now() && !playing && answer?.state !== 'gone' && (
          <div className="form-actions">
            {canStillSave && (
              <Button size="sm" onClick={() => { open.reset(); save.mutate(); }} pending={save.isPending} pendingLabel="Saving…" disabled={busy}>
                Save the recording
              </Button>
            )}
            {!canStillSave && (
              <Button variant="secondary" size="sm" icon="video" onClick={() => { save.reset(); open.mutate(); }} pending={open.isPending} pendingLabel="Looking…" disabled={busy}>
                {answer ? 'Look again' : 'Show the recording'}
              </Button>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}
