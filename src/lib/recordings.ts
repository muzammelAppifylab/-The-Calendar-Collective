/**
 * Where a booking's recorded meeting stands (`src/server/routes/recordings.ts`). The platform keeps a recording for 30 days
 * and plays it only once staff saved it as one of the site's videos: `ready` is there to be saved, `play` can be watched.
 * A client only ever hears `play`, `not_ready`, `gone` or `none`.
 */
export type RecordingState = 'play' | 'ready' | 'saving' | 'failed' | 'not_ready' | 'gone' | 'none';

/** Where it stands as the job last saw it (`src/server/recordings.ts`); null = not known yet. `ready`, `failed`: staff still have to save it. */
export type KeptState = 'ready' | 'saving' | 'failed' | 'saved' | 'none' | 'gone';
/** Whether a recording could be saved among the site's videos now. */
export type VideoRoom = 'ok' | 'full' | 'off';

export interface RecordingAnswer {
  state: RecordingState;
  /** `ready`, `failed`: when the platform deletes it. */
  deletesAfter?: string | null;
  /** `play`: theirs alone and short-lived. Never kept. */
  link?: {url: string; expiresAt: string; kind: 'hls' | 'file'};
}
