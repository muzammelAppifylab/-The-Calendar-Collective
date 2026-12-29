import {useMutation} from '@tanstack/react-query';
import {useEffect, useRef} from 'react';

import {BANNER_RULES} from '../lib/banner';
import {putFile} from '../platform/files-browser';
import {bookingApi} from './booking-api';
import {Button, ErrorNote} from './ui';

type Banner = {fileId: string; url: string};

/** Asks for the upload, sends the picture straight to the site's storage, then has it checked: its lasting link. */
async function upload(file: File): Promise<Banner> {
  if (!(BANNER_RULES.types as readonly string[]).includes(file.type)) throw new Error(BANNER_RULES.typeMessage);
  if (file.size > BANNER_RULES.maxBytes) throw new Error(BANNER_RULES.sizeMessage);
  const {fileId, upload: grant} = await bookingApi.startBanner({name: file.name, contentType: file.type, size: file.size});
  const sent = await putFile(grant, file);
  if (!sent.ok) throw new Error(sent.message);
  return (await bookingApi.completeBanner(fileId)).banner;
}

const ABOVE = {label: 'Picture above the page', alt: 'The picture above the booking page', hint: 'Best at 1600 × 400; the middle shows on phones.'};
const PHOTO = {label: 'Photo', alt: 'The photo on the page', hint: 'It shows as a circle, cut around the middle.'};

/** The picture above a service's booking page, or a host's `photo`: uploaded as soon as it is picked, saved with the form. */
export function BannerPicker({
  value,
  onChange,
  onBusy,
  error,
  readOnly,
  photo = false,
}: {
  value: Banner | null;
  onChange: (banner: Banner | null) => void;
  /** A picture is on its way up. */
  onBusy: (busy: boolean) => void;
  error?: string;
  readOnly?: boolean;
  photo?: boolean;
}) {
  const words = photo ? PHOTO : ABOVE;
  const input = useRef<HTMLInputElement>(null);
  const send = useMutation({mutationFn: upload, onSuccess: onChange});
  const {isPending} = send;
  useEffect(() => {
    onBusy(isPending);
    return () => onBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPending]);
  return (
    <div className="field" role="group" aria-labelledby="f-banner-label" data-invalid={error ? '' : undefined}>
      <span className="field-label" id="f-banner-label">
        {words.label}<span className="muted"> (optional)</span>
      </span>
      {value && <img className={photo ? 'photo-preview' : 'banner-preview'} src={value.url} alt={words.alt} />}
      <div className="banner-actions">
        <input
          ref={input}
          type="file"
          className="visually-hidden"
          tabIndex={-1}
          aria-hidden="true"
          accept={BANNER_RULES.types.join(',')}
          disabled={readOnly || isPending}
          onChange={event => {
            const file = event.target.files?.[0];
            // The same file again after an error is a change too.
            event.target.value = '';
            if (file) send.mutate(file);
          }}
        />
        <Button variant="secondary" size="sm" onClick={() => input.current?.click()} pending={isPending} pendingLabel="Uploading…" disabled={readOnly} aria-describedby="f-banner-hint">
          {photo ? (value ? 'Change photo' : 'Add a photo') : value ? 'Change picture' : 'Add a picture'}
        </Button>
        {value && !isPending && (
          <Button
            variant="ghost"
            size="sm"
            disabled={readOnly}
            onClick={() => {
              send.reset();
              onChange(null);
            }}>
            Remove
          </Button>
        )}
      </div>
      <p className="field-hint" id="f-banner-hint">
        JPG, PNG or WebP, at most 5 MB. {words.hint}
      </p>
      {send.error && <ErrorNote error={send.error} title="Not uploaded" />}
      {error && (
        <p className="field-error editor-error" role="alert" tabIndex={-1}>
          {error}
        </p>
      )}
    </div>
  );
}
