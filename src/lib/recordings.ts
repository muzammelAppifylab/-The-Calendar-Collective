/**
 * Where a booking's recorded meeting stands (`src/server/routes/recordings.ts`). The platform keeps a recording for 30 days
 * and plays it only once staff saved it as one of the site's videos: `ready` is there to be saved, `play` can be watched.
 * A client only ever hears `play`, `not_ready`, `gone` or `none`.
 */
export type RecordingState = 'play' | 'ready' | 'saving' | 'failed' | 'not_ready' | 'gone' | 'none';

export interface RecordingAnswer {
  state: RecordingState;
  /** `ready`, `failed`: when the platform deletes it. */
  deletesAfter?: string | null;
  /** `play`: theirs alone and short-lived. Never kept. */
  link?: {url: string; expiresAt: string; kind: 'hls' | 'file'};
}
