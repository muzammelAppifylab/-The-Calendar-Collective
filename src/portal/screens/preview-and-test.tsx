import {useMutation, useQuery} from '@tanstack/react-query';

import {ApiError} from '../api';
import {bookingSettingsQuery, ownerSettingsQuery} from '../queries';
import {useMe} from '../shared';
import {Button, buttonClass, ErrorNote, Notice, useToast} from '../ui';

/** "Preview" and "Send me a test" under an email's text, for a booking's emails and for news. */

/** Said once it went, or didn't because this is a test copy. */
export const testSaid = (sent: {to: string; test: boolean}) => (sent.test ? 'This copy of the site emails nobody. On the live site, the test goes to you.' : `Sent to ${sent.to}.`);
export const hasNoAddress = (error: unknown) => error instanceof ApiError && error.code === 'no_address';

/** Where a test goes: my own address; for the site's owner, whose account has none, the one in Booking settings. Null: there is none; undefined: not known. */
function useTestAddress(): string | null | undefined {
  const me = useMe().data;
  const mine = me?.viewer.email;
  const owner = Boolean(me?.viewer.platformOwner && !mine);
  // Looked at again when they come back from the settings in the other tab.
  const own = useQuery({...ownerSettingsQuery, enabled: owner, refetchOnWindowFocus: 'always'}).data;
  const site = useQuery({...bookingSettingsQuery, enabled: owner, refetchOnWindowFocus: 'always'}).data;
  if (mine) return mine;
  return owner && own && site ? own.ownerEmail || site.settings.contactEmail || null : undefined;
}

/** A text with its web addresses as links; a full stop or a bracket after one isn't part of it. */
const linked = (text: string) =>
  text.split(/(https:\/\/[^\s<>"{}]*[^\s<>"{}.,;:!?)\]])/).map((part, i) =>
    i % 2 ? (
      <a key={i} href={part} target="_blank" rel="noopener noreferrer">
        {part}
      </a>
    ) : (
      part
    )
  );

/** In a tab of its own: what is typed here stays. */
const settingsLink = (
  <a className={buttonClass({variant: 'secondary', size: 'sm'})} href="/dashboard/booking-settings" target="_blank" rel="noopener noreferrer">
    Open Booking settings
  </a>
);

export function PreviewAndTest<T>({draft, onPreview, onTest, ready = true, label = 'Preview', note, links = false}: {
  /** The email as it is typed now. */
  draft: T;
  onPreview: (draft: T) => Promise<{preview: {subject: string; text: string | null}}>;
  onTest: (draft: T) => Promise<{to: string; test: boolean}>;
  ready?: boolean;
  label?: string;
  note?: string;
  /** Web addresses in the text are links in this email (`addressLinks`, src/server/campaigns.ts). */
  links?: boolean;
}) {
  const toast = useToast();
  const to = useTestAddress();
  const preview = useMutation({mutationFn: onPreview});
  const test = useMutation({mutationFn: onTest, onSuccess: sent => toast.success(testSaid(sent))});
  const old = preview.data && JSON.stringify(preview.variables) !== JSON.stringify(draft);
  const nowhere = to === null || hasNoAddress(test.error);
  return (
    <>
      <div className="form-actions">
        <Button variant="secondary" size="sm" icon="eye" disabled={!ready} pending={preview.isPending} pendingLabel="Previewing…" onClick={() => preview.mutate(draft)}>
          {label}
        </Button>
        <Button variant="secondary" size="sm" icon="mail" disabled={!ready} pending={test.isPending} pendingLabel="Sending…" onClick={() => test.mutate(draft)}>
          Send me a test
        </Button>
      </div>
      {(to || note) && (
        <p className="field-hint">
          {to && `The test goes to ${to}.`} {note}
        </p>
      )}
      {nowhere && !to ? (
        <Notice tone="warning" title="There is no address to send a test to" action={settingsLink}>
          Your account has none here. Add the owner’s email in Booking settings, then come back to this tab.
        </Notice>
      ) : (
        test.error && !hasNoAddress(test.error) && <ErrorNote error={test.error} title="No test sent" />
      )}
      {preview.error && <ErrorNote error={preview.error} title="No preview" />}
      {preview.data && (
        <Notice tone="info" title={preview.data.preview.subject}>
          <span className="automation-preview">{links ? linked(preview.data.preview.text ?? '') : preview.data.preview.text}</span>
          {old && <p className="field-hint">You changed the email since. Press “{label}” to see it as it is now.</p>}
        </Notice>
      )}
    </>
  );
}
