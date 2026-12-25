import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import type {ExportKind, ExportStatus} from '../../lib/exports';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {saveBlob} from '../booking-shared';
import {latestExportQuery} from '../queries';
import {useMe} from '../shared';
import {Button, useToast} from '../ui';

const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit'});

/** One line on the newest export: running, ready (rows, until when), or why it failed. */
function exportNote(e: ExportStatus): string {
  if (e.status === 'running') return 'Making the CSV…';
  if (e.status === 'failed') return e.error ?? 'The export failed. Try again.';
  if (e.status === 'expired') return '';
  const rows = `${e.rows.toLocaleString()} ${e.rows === 1 ? 'row' : 'rows'}`;
  const cut = e.truncated ? `, the first ${e.rows.toLocaleString()} only (narrow the filter for the rest)` : '';
  return `${rows}${cut}. Download until ${e.expiresAt ? time(e.expiresAt) : 'tomorrow'}.`;
}

/**
 * "Export CSV" for a list (docs/CALENDLY-PARITY-DESIGN.md step 2.9): what the list shows (its filter, scope and masking).
 * A small list downloads at once. A long one is made in the background: followed every 2 s while it runs, then offered. Shown only to
 * people with `site:booking:export` or `_own`. The download asks for a fresh 5-minute link and opens it.
 */
export function ExportCsv({kind, filter, fileStart = ''}: {kind: ExportKind; filter: Record<string, string>; /** Only a file named like this is this list's (one event's among all). */ fileStart?: string}) {
  const me = useMe();
  const abilities = me.data?.abilities;
  const allowed = Boolean(abilities?.exportBookings || abilities?.exportOwnBookings);
  const queryClient = useQueryClient();
  const toast = useToast();
  const latest = useQuery({...latestExportQuery(kind), enabled: allowed});
  const [opening, setOpening] = useState(false);

  const start = useMutation({
    mutationFn: async () => {
      const clean: Record<string, string> = {};
      for (const [k, v] of Object.entries(filter)) if (v) clean[k] = v;
      const {file} = await bookingApi.exportNow(kind, clean);
      if (!file) return bookingApi.startExport(kind, clean);
      saveBlob(new Blob([file.csv], {type: 'text/csv;charset=utf-8'}), file.fileName);
      return null;
    },
    onSuccess: res => {
      if (!res) return void toast.success('Your CSV file is downloaded.');
      queryClient.setQueryData(latestExportQuery(kind).queryKey, res.export);
      if (res.export.status === 'failed') toast.danger(res.export.error ?? 'The export failed.');
    },
    onError: error => {
      // Already running: follow that one.
      if (error instanceof ApiError && error.status === 409) void queryClient.invalidateQueries({queryKey: latestExportQuery(kind).queryKey});
      toast.danger(error.message);
    },
  });

  if (!allowed) return null;
  const current = latest.data && (latest.data.status === 'running' || (latest.data.fileName ?? '').startsWith(fileStart)) ? latest.data : null;
  const running = start.isPending || current?.status === 'running';

  const download = async (e: ExportStatus) => {
    setOpening(true);
    try {
      const link = await bookingApi.exportLink(e.id);
      window.location.assign(link.url);
    } catch (error) {
      toast.danger(error instanceof Error ? error.message : 'The download failed.');
      void queryClient.invalidateQueries({queryKey: latestExportQuery(kind).queryKey});
    } finally {
      setOpening(false);
    }
  };

  const note = current ? exportNote(current) : '';
  return (
    <div className="export-csv">
      {current?.status === 'ready' && (
        <Button variant="secondary" icon="download" pending={opening} pendingLabel="Opening…" onClick={() => void download(current)}>
          Download {current.fileName}
        </Button>
      )}
      <Button variant="secondary" icon="file" pending={running} pendingLabel="Exporting…" onClick={() => start.mutate()}>
        Export CSV
      </Button>
      {note && (
        <p className={current?.status === 'failed' ? 'export-csv-note danger' : 'export-csv-note muted'} role="status">
          {note}
        </p>
      )}
    </div>
  );
}
