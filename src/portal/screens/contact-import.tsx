import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useRef, useState} from 'react';

import {IMPORT_LIMITS as I, importParts, type ImportPart, type ImportResult, readImportFile, sumResults} from '../../lib/contact-import';
import {contactApi, contactSetupQuery} from '../contact-api';
import {Button, Card, DefinitionList, Drawer, ErrorNote, Field, Notice, Select, useToast} from '../ui';

const people = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'person' : 'people'}`;

type Ready = {name: string; parts: ImportPart[]; skipped: ImportResult['skipped']};

/** The skipped lines with their reasons, the first hundred. */
function Skipped({skipped}: {skipped: ImportResult['skipped']}) {
  if (!skipped.length) return null;
  return (
    <Card title={`${skipped.length.toLocaleString()} ${skipped.length === 1 ? 'line' : 'lines'} left out`} description="Correct them in your file and import it again: the others stay as they are." flush>
      <ul className="list contact-skipped">
        {skipped.slice(0, I.reasons).map((s, i) => (
          <li key={i} className="list-row">
            <span className="num muted">Line {s.line}</span>
            <span>{s.reason}</span>
          </li>
        ))}
        {skipped.length > I.reasons && <li className="list-row muted">And {(skipped.length - I.reasons).toLocaleString()} more.</li>}
      </ul>
    </Card>
  );
}

/**
 * "Import from a file": choose a CSV, see what would happen, then do it. The file is read in the browser and goes to
 * the server in parts, one after the other; a part that fails stops the import, and importing the file again is safe.
 */
export function ImportContacts({onClose}: {onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const setup = useQuery(contactSetupQuery);
  const input = useRef<HTMLInputElement>(null);
  const [list, setList] = useState('');
  const [step, setStep] = useState('');
  const [done, setDone] = useState<ImportResult | null>(null);
  const listId = list ? Number(list) : null;

  const each = async (file: Ready, words: string, call: (part: ImportPart) => Promise<ImportResult>) => {
    const results: ImportResult[] = [];
    for (const [i, part] of file.parts.entries()) {
      setStep(file.parts.length > 1 ? `${words} ${i + 1} of ${file.parts.length}…` : `${words}…`);
      results.push(await call(part));
    }
    return sumResults(results, file.skipped);
  };

  const check = useMutation({
    mutationFn: async ({file, to}: {file: File | Ready; to: number | null}): Promise<{file: Ready; plan: ImportResult}> => {
      let ready: Ready;
      if (file instanceof File) {
        if (file.size > I.bytes) throw new Error('This file is over 2 MB. Split it and import the parts one by one.');
        const text = await file.text();
        // Saved in another alphabet than UTF-8: names would come in broken.
        if (text.includes('\uFFFD') || text.includes('\u0000')) throw new Error('This file isn’t a CSV file in UTF-8. In Excel, choose “CSV UTF-8” when you save it.');
        const read = readImportFile(text);
        if ('error' in read) throw new Error(read.error);
        ready = {name: file.name, parts: importParts(read), skipped: read.skipped};
      } else ready = file;
      return {file: ready, plan: await each(ready, 'Checking', part => contactApi.checkImport(part, to))};
    },
  });
  const run = useMutation({
    mutationFn: (file: Ready) => each(file, 'Importing', part => contactApi.runImport(part, listId)),
    onSuccess: result => {
      setDone(result);
      toast.success(`Imported ${people(result.added + result.updated)}.`);
    },
    // Also after a failure: the parts before it are saved.
    onSettled: () => queryClient.invalidateQueries({queryKey: ['contacts']}),
  });
  const busy = check.isPending || run.isPending;
  const ready = check.data;
  const plan = ready?.plan;
  const changes = plan ? plan.added + plan.updated : 0;
  const lists = setup.data?.lists ?? [];
  const fields = setup.data?.fields ?? [];

  const picker = (
    <>
      <input
        ref={input}
        type="file"
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        accept=".csv,text/csv"
        disabled={busy}
        onChange={event => {
          const file = event.target.files?.[0];
          // The same file again, corrected, is a change too.
          event.target.value = '';
          if (!file) return;
          run.reset();
          check.mutate({file, to: listId});
        }}
      />
      <Button variant={plan ? 'secondary' : 'primary'} icon="file" pending={check.isPending} pendingLabel={step} disabled={busy} onClick={() => input.current?.click()}>
        {ready ? 'Choose another file' : 'Choose a CSV file'}
      </Button>
    </>
  );

  return (
    <Drawer
      open
      onClose={onClose}
      dismissible={!busy}
      title="Import contacts"
      description="From a spreadsheet saved as CSV. You see what will happen before anything is saved."
      footer={
        done ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            {plan && (
              <Button pending={run.isPending} pendingLabel={step} disabled={!changes || busy} onClick={() => run.mutate(ready.file)}>
                {changes ? `Import ${people(changes)}` : 'Nothing to import'}
              </Button>
            )}
          </>
        )
      }>
      {done ? (
        <>
          <Notice tone="success" title="Import finished">
            {people(done.added)} added, {people(done.updated)} updated.
          </Notice>
          <Skipped skipped={done.skipped} />
        </>
      ) : (
        <>
          <Notice title="Importing is not permission to send marketing">
            People you import have not agreed to marketing emails, and none is noted for them. Only add people who know you have their details.
          </Notice>
          <div className="form-stack">
            <p>
              The first line names the columns: <strong>Email</strong> (needed), <strong>Name</strong> (or First name and Last name), <strong>Phone</strong> with its country code, <strong>Company</strong>
              {fields.length ? `, and your own: ${fields.map(f => f.name).join(', ')}` : ''}. At most {I.rows.toLocaleString()} people and 2 MB.
            </p>
            {lists.length > 0 && (
              <Field id="import-list" label="Put them on a list" optional>
                <Select
                  id="import-list"
                  value={list}
                  disabled={busy}
                  onChange={event => {
                    const to = event.target.value;
                    setList(to);
                    // The list changes what there is to do.
                    if (ready) check.mutate({file: ready.file, to: to ? Number(to) : null});
                  }}
                  options={[{value: '', label: 'No list'}, ...lists.map(l => ({value: String(l.id), label: l.name}))]}
                />
              </Field>
            )}
            <div>{picker}</div>
          </div>
          {check.error && <ErrorNote error={check.error} title="This file can’t be used" />}
          {plan && !check.isPending && (
            <>
              <Card title={ready.file.name} description="Nothing is saved yet.">
                <DefinitionList
                  items={[
                    {label: 'New', value: people(plan.added)},
                    {label: 'Updated', value: `${people(plan.updated)}. Empty cells change nothing.`},
                    ...(plan.same ? [{label: 'No change', value: people(plan.same)}] : []),
                    ...(plan.unused.length ? [{label: 'Columns not used', value: plan.unused.join(', ')}] : []),
                  ]}
                />
              </Card>
              <Skipped skipped={plan.skipped} />
            </>
          )}
          {run.error && (
            <ErrorNote error={new Error(`${run.error.message} Some people may be in already. Import the same file again: nobody is added twice.`)} title="The import stopped" />
          )}
        </>
      )}
    </Drawer>
  );
}
