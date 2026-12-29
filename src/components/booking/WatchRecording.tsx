import {useCallback, useEffect, useRef, useState} from 'react';

import type {RecordingAnswer} from '../../lib/recordings';
import {siteFetch} from '../../platform/browser';
import '../../platform/player/player.css';
import './recording-player.css';
import {playerClasses} from '../../platform/player/player-classes';
import {VideoPlayer} from '../../platform/player/video-player';

type Link = NonNullable<RecordingAnswer['link']>;
const ask = async (path: string): Promise<RecordingAnswer | null> => {
  const res = await siteFetch(path, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'}).catch(() => null);
  // Not theirs to watch any more reads as gone.
  if (res?.status === 404) return {state: 'gone'};
  return res?.ok ? ((await res.json().catch(() => null)) as RecordingAnswer | null) : null;
};

/** Plays a recording from a link just made for this viewer; a fresh one is asked for before it runs out. */
export function RecordingPlayer({link, path, title, locale, onLost}: {link: Link; path: string; title: string; locale?: string; onLost: () => void}) {
  return (
    <VideoPlayer
      src={link.url}
      type={link.kind === 'hls' ? 'application/vnd.apple.mpegurl' : undefined}
      expiresAt={link.expiresAt}
      renewLink={async () => {
        const next = await ask(path);
        return next?.link ? {src: next.link.url, expiresAt: next.link.expiresAt} : null;
      }}
      onLinkLost={onLost}
      onError={onLost}
      title={title}
      locale={locale}
      classNames={playerClasses}
      className="recording-player"
    />
  );
}

const ENGLISH = {
  title: 'Recording',
  opening: 'Opening the recording…',
  notReady: 'The recording isn’t ready yet. Come back later.',
  gone: 'The recording is no longer available. Recordings are kept for 30 days.',
  none: 'Nothing was recorded.',
  down: 'The recording can’t open right now. Try again in a minute.',
  again: 'Try again',
};

/**
 * The client's own recorded meeting: opened where they pressed "Watch the recording" (`/b/<token>/watch`, "Your bookings"), so
 * it asks once by itself. `path`: the route that checks they may watch and makes the link.
 */
export default function WatchRecording({path, labels = ENGLISH, locale}: {path: string; labels?: typeof ENGLISH; locale?: string}) {
  const [answer, setAnswer] = useState<RecordingAnswer | null | 'asking'>('asking');
  const asked = useRef(false);
  const open = useCallback(async () => {
    setAnswer('asking');
    setAnswer(await ask(path));
  }, [path]);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void open();
  }, [open]);

  if (answer === 'asking') {
    return (
      <p role="status" aria-busy="true">
        <span className="spinner" aria-hidden="true" /> {labels.opening}
      </p>
    );
  }
  if (answer?.link) return <RecordingPlayer link={answer.link} path={path} title={labels.title} locale={locale} onLost={() => setAnswer(null)} />;
  const text = !answer ? labels.down : answer.state === 'gone' ? labels.gone : answer.state === 'none' ? labels.none : labels.notReady;
  return (
    <>
      <p role="status">{text}</p>
      {answer?.state !== 'gone' && answer?.state !== 'none' && (
        <p>
          <button className="button" type="button" onClick={() => void open()}>
            {labels.again}
          </button>
        </p>
      )}
    </>
  );
}
