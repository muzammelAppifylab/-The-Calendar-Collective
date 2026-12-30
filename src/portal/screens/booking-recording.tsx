import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {RecordingPlayer} from '../../components/booking/WatchRecording';
import type {BookingAdminRow} from '../../lib/booking';
import type {RecordingAnswer} from '../../lib/recordings';
import {bookingApi} from '../booking-api';
import {formatDay} from '../booking-shared';
import {Button, Card, Checkbox, ErrorNote, useToast} from '../ui';

const wordsOf = (a: RecordingAnswer, canSave: boolean, over: boolean) => {
  const until = a.deletesAfter ? ` It is deleted on ${formatDay(a.deletesAfter)}.` : '';
  switch (a.state) {
    case 'ready':
      return `${canSave ? 'It is ready. Save it to watch it: it then stays with the site’s videos and uses their hours.' : 'It is ready. Somebody who manages this booking has to save it first.'}${until}`;
    case 'failed':
      return `Saving it didn’t work.${canSave ? ' Try again.' : ''}${until}`;
    case 'saving':
      return 'It is being saved. That takes minutes to hours: look again later.';
    case 'not_ready':
      return 'It isn’t ready yet: the meeting may still be going on, or it only just ended. Look again in a few minutes.';
    case 'gone':
      return 'It is gone. Recordings are deleted 30 days after the meeting, unless they were saved.';
    default:
      return over ? 'Nothing was recorded.' : 'Nothing is recorded yet: the meeting hasn’t ended.';
  }
};

/** In a booking's drawer: its recorded meeting, and whether the client may watch it. The video is asked for only when pressed, and its link is never kept. */
export function BookingRecording({booking: b, canSave}: {booking: BookingAdminRow; canSave: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  // Waiting to be saved, as last seen: "Save" is there at once.
  const [answer, setAnswer] = useState<RecordingAnswer | null>(b.recordingState === 'ready' || b.recordingState === 'failed' ? {state: b.recordingState, deletesAfter: b.recordingDeletesAt} : null);
  const [lost, setLost] = useState(false);
  const done = (next: RecordingAnswer) => {
    setLost(false);
    setAnswer(next);
    // The list's mark, and what waits to be saved, may be another now.
    void queryClient.invalidateQueries({queryKey: ['bookings']});
  };
  const open = useMutation({mutationFn: () => bookingApi.watchRecording(b.id), onSuccess: done});
  const save = useMutation({mutationFn: () => bookingApi.saveRecording(b.id), onSuccess: done});
  const share = useMutation({
    mutationFn: (watch: boolean) => bookingApi.shareRecording(b.id, watch),
    onSuccess: ({recordingFor}) => {
      toast.success(recordingFor === 'CLIENT' ? 'The client can watch it, once it is saved.' : 'Only staff can watch it now.');
      return queryClient.invalidateQueries({queryKey: ['bookings']});
    },
  });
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
              ? wordsOf(answer, canSave, over)
              : over ? (b.recordingState === 'none' ? 'Nothing was recorded.' : b.recordingState === 'gone' ? 'It is gone. Recordings are deleted 30 days after the meeting, unless they were saved.' : b.recordingState === 'saved' ? 'It is saved, and stays with the site’s videos.' : 'This meeting was recorded.') : 'The room of this meeting is set to record it.'}
        </p>
        {error && <ErrorNote error={error} />}
        {canSave ? (
          <Checkbox
            label={b.appointment.group ? 'This client can watch it' : 'Client can watch it'}
            description="Once it is saved: they get one email then, and watch from their booking’s page. Untick it, and they no longer can."
            checked={share.isPending ? share.variables : b.recordingFor === 'CLIENT'}
            onChange={on => share.mutate(on)}
            disabled={share.isPending}
          />
        ) : (
          <p className="muted">{b.recordingFor === 'CLIENT' ? 'The client can watch it too, once it is saved.' : 'Only staff can watch it.'}</p>
        )}
        {share.error && <ErrorNote error={share.error} />}
        {playing && <RecordingPlayer link={playing} path={`/site-api/recordings/admin/${b.id}`} title={`Recording of ${b.appointment.title}`} onLost={() => setLost(true)} />}
        {(b.recordingState === 'saved' || answer?.state === 'play' || answer?.state === 'saving') && <p className="muted">A saved recording can only be deleted by the site owner, in EzyStudio, under Storage.</p>}
        {new Date(b.startsAt).getTime() <= Date.now() && !playing && answer?.state !== 'gone' && b.recordingState !== 'gone' && b.recordingState !== 'none' && (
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
