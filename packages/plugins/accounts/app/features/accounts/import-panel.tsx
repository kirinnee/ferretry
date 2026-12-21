/**
 * "IMPORT LOGINS" (docs/secrets.md › Import): pick an export file, see the logins in it (names, sites, usernames; never a
 * password), tick the ones to keep, and confirm with your passkey. The file is read here and held by the daemon in memory for
 * ten minutes; nothing is saved for a row you did not tick, and every login saved asks first before a ferret may use it.
 */
import { Button } from '@ferretry/app/ui';
import { type ReactNode, useId, useState } from 'react';
import {
  IMPORT_ERROR_CODES,
  IMPORT_FORMAT_WORDS,
  IMPORT_MAX_BYTES,
  IMPORT_TOO_LARGE_WORDS,
  type ImportPreview,
  type ImportResult,
} from '../../../contract/routes/index.ts';
import {
  IMPORT_INTRO,
  IMPORT_SEED_NOTE,
  importFailureWords,
  initialChoice,
  PROBLEM_WORDS,
  requestOf,
  rowReplaceable,
  summaryWords,
  type ImportChoice,
} from '../../lib/account-import.ts';
import { Check, Plus } from '../../shell.tsx';
import { cancelImport, commitImport, listImports, stageImport, type AccountsClient } from './accounts-api.ts';

type Phase =
  | { readonly kind: 'closed' }
  | { readonly kind: 'pick'; readonly failure?: string }
  | {
      readonly kind: 'ticking';
      readonly preview: ImportPreview;
      readonly choice: ImportChoice;
      readonly failure?: string;
    }
  | { readonly kind: 'saving'; readonly preview: ImportPreview; readonly choice: ImportChoice }
  | { readonly kind: 'done'; readonly result: ImportResult };

const toggled = (set: ReadonlySet<number>, row: number, on: boolean): ReadonlySet<number> => {
  const next = new Set(set);
  if (on) next.add(row);
  else next.delete(row);
  return next;
};

export function ImportPanel({
  client,
  onSaved,
}: {
  readonly client: AccountsClient;
  readonly onSaved: () => void;
}): ReactNode {
  const [phase, setPhase] = useState<Phase>({ kind: 'closed' });
  const [waiting, setWaiting] = useState<readonly ImportPreview[]>([]);
  const fileId = useId();
  const open = async (): Promise<void> => {
    setPhase({ kind: 'pick' });
    try {
      setWaiting(await listImports(client));
    } catch (cause) {
      setPhase({ kind: 'pick', failure: importFailureWords(cause) });
    }
  };

  const choose = async (file: File | undefined): Promise<void> => {
    if (file === undefined) return;
    try {
      if (file.size > IMPORT_MAX_BYTES) throw new Error(IMPORT_TOO_LARGE_WORDS);
      const preview = await stageImport(client, await file.text());
      setPhase({ kind: 'ticking', preview, choice: initialChoice(preview) });
    } catch (cause) {
      setPhase({ kind: 'pick', failure: importFailureWords(cause) });
    }
  };

  if (phase.kind === 'closed')
    return (
      <div className="mt-2">
        <button className="kt-btn min-h-[44px]" data-accounts-import-open="" onClick={() => void open()} type="button">
          <Plus aria-hidden="true" size={14} /> Import logins
        </button>
      </div>
    );

  if (phase.kind === 'done')
    return (
      <section
        aria-label="Import logins"
        className="flex min-w-0 flex-col gap-2 border-t border-border pt-4"
        data-accounts-import=""
      >
        <p className="m-0 text-ui text-fg" data-accounts-import-done="" role="status">
          Saved {String(phase.result.created.length)} login{phase.result.created.length === 1 ? '' : 's'}
          {phase.result.replaced.length > 0
            ? `, replaced ${String(phase.result.replaced.length)} password${phase.result.replaced.length === 1 ? '' : 's'}`
            : ''}
          {phase.result.seeds > 0
            ? `, ${String(phase.result.seeds)} code seed${phase.result.seeds === 1 ? '' : 's'}`
            : ''}
          {phase.result.skippedDuplicates > 0
            ? `. Skipped ${String(phase.result.skippedDuplicates)} you already had.`
            : '.'}{' '}
          Ferrets ask you first before using any of them.
        </p>
        <button className="kt-btn min-h-[44px] self-start" onClick={() => setPhase({ kind: 'closed' })} type="button">
          Done
        </button>
      </section>
    );

  if (phase.kind === 'pick')
    return (
      <section
        aria-label="Import logins"
        className="flex min-w-0 flex-col gap-3 border-t border-border pt-4"
        data-accounts-import=""
      >
        <p className="m-0 text-cell text-muted">{IMPORT_INTRO}</p>
        <p className="m-0 text-meta text-faint">Reads {Object.values(IMPORT_FORMAT_WORDS).join(', ')}.</p>
        {waiting.length === 0 ? null : (
          <div className="flex min-w-0 flex-col gap-2" data-accounts-import-waiting="">
            <p className="m-0 text-cell font-medium text-fg">Waiting imports</p>
            {waiting.map(preview => (
              <div className="flex min-w-0 flex-wrap items-center gap-2" key={preview.id}>
                <span className="min-w-0 break-words text-meta text-muted">
                  {IMPORT_FORMAT_WORDS[preview.format]} · {String(preview.rows.length)} logins · {preview.id}
                </span>
                <button
                  className="kt-btn min-h-[44px]"
                  data-accounts-import-resume=""
                  type="button"
                  onClick={async () => {
                    try {
                      const fresh = (await listImports(client)).find(item => item.id === preview.id);
                      if (fresh === undefined) throw new Error('That import is gone. Choose the file again.');
                      setPhase({ kind: 'ticking', preview: fresh, choice: initialChoice(fresh) });
                    } catch (cause) {
                      setPhase({ kind: 'pick', failure: importFailureWords(cause) });
                    }
                  }}
                >
                  Open preview
                </button>
                <button
                  className="kt-btn min-h-[44px]"
                  data-accounts-import-cancel-waiting=""
                  type="button"
                  onClick={async () => {
                    try {
                      await cancelImport(client, preview.id);
                      setWaiting(await listImports(client));
                    } catch (cause) {
                      setPhase({ kind: 'pick', failure: importFailureWords(cause) });
                    }
                  }}
                >
                  Cancel import
                </button>
              </div>
            ))}
          </div>
        )}
        <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg" htmlFor={fileId}>
          Export file
          <input
            accept=".csv,text/csv"
            className="min-h-[44px] text-ui"
            data-accounts-import-file=""
            id={fileId}
            onChange={event => void choose(event.target.files?.[0])}
            type="file"
          />
        </label>
        {phase.failure === undefined ? null : (
          <p className="m-0 text-meta text-err" data-accounts-import-failure="" role="alert">
            {phase.failure}
          </p>
        )}
        <button className="kt-btn min-h-[44px] self-start" onClick={() => setPhase({ kind: 'closed' })} type="button">
          Cancel
        </button>
      </section>
    );

  const { preview, choice } = phase;
  const saving = phase.kind === 'saving';
  const { request, accounts, seeds } = requestOf(preview, choice);
  const anySeed = preview.rows.some(row => row.hasSeed);
  const set = (next: ImportChoice): void => setPhase({ kind: 'ticking', preview, choice: next });

  const cancel = async (): Promise<void> => {
    try {
      await cancelImport(client, preview.id);
      setPhase({ kind: 'closed' });
    } catch (cause) {
      setPhase({ kind: 'ticking', preview, choice, failure: importFailureWords(cause) });
    }
  };
  const save = async (): Promise<void> => {
    setPhase({ kind: 'saving', preview, choice });
    try {
      const result = await commitImport(client, preview.id, request);
      setPhase({ kind: 'done', result });
      onSaved();
    } catch (cause) {
      if (
        typeof cause === 'object' &&
        cause !== null &&
        'code' in cause &&
        cause.code === IMPORT_ERROR_CODES.stalePreview
      ) {
        try {
          const fresh = (await listImports(client)).find(item => item.id === preview.id);
          if (fresh !== undefined) {
            setPhase({
              kind: 'ticking',
              preview: fresh,
              choice: initialChoice(fresh),
              failure: importFailureWords(cause),
            });
            return;
          }
        } catch {
          /* Keep the refusal visible if the machine cannot refresh the preview. */
        }
      }
      setPhase({ kind: 'ticking', preview, choice, failure: importFailureWords(cause) });
    }
  };

  return (
    <section
      aria-label="Import logins"
      className="flex min-w-0 flex-col gap-3 border-t border-border pt-4"
      data-accounts-import=""
    >
      <p className="m-0 text-cell font-medium text-fg" data-accounts-import-format="">
        {IMPORT_FORMAT_WORDS[preview.format]}: {String(preview.rows.length)} login{preview.rows.length === 1 ? '' : 's'}
      </p>
      <ul className="m-0 flex max-h-[28rem] list-none flex-col overflow-y-auto p-0" data-accounts-import-rows="">
        {preview.rows.map(row => {
          const duplicate = row.duplicateOf !== undefined;
          const on = duplicate ? choice.replace.has(row.row) : choice.ticked.has(row.row);
          const blocked = row.problem !== undefined || (duplicate && !rowReplaceable(row));
          const flags = [
            row.hasPassword ? 'password' : 'no password',
            ...(row.hasNote ? ['note'] : []),
            ...(row.hasSeed ? ['code seed'] : []),
          ];
          return (
            <li
              className="min-w-0 border-b border-border last:border-b-0"
              data-accounts-import-row={row.row}
              key={row.row}
            >
              <label className="flex min-h-[52px] min-w-0 items-start gap-3 py-2">
                <input
                  checked={on}
                  className="mt-1 size-5 shrink-0"
                  data-accounts-import-tick=""
                  disabled={saving || blocked}
                  onChange={event =>
                    set(
                      duplicate
                        ? { ...choice, replace: toggled(choice.replace, row.row, event.target.checked) }
                        : { ...choice, ticked: toggled(choice.ticked, row.row, event.target.checked) },
                    )
                  }
                  type="checkbox"
                />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate text-ui font-medium text-fg">{row.name}</span>
                  <span className="truncate text-meta text-muted">
                    {[row.host, row.username].filter(part => part !== undefined).join(' · ') || 'No site or username'} (
                    {flags.join(', ')})
                  </span>
                  {row.duplicateOf === undefined ? null : (
                    <span className="text-meta text-warn" data-accounts-import-duplicate="">
                      You already have this as {row.duplicateOf}: it is skipped unless you tick this to replace its
                      password.
                    </span>
                  )}
                  {row.problem === undefined ? null : (
                    <span className="text-meta text-err" role="alert">
                      {PROBLEM_WORDS[row.problem]}
                    </span>
                  )}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {anySeed ? (
        <label className="flex min-h-[44px] min-w-0 items-start gap-3 text-cell text-fg">
          <input
            checked={choice.seeds}
            className="mt-1 size-5 shrink-0"
            data-accounts-import-seeds=""
            disabled={saving}
            onChange={event => set({ ...choice, seeds: event.target.checked })}
            type="checkbox"
          />
          <span>
            Also import code seeds
            <span className="block text-meta text-muted">{IMPORT_SEED_NOTE}</span>
          </span>
        </label>
      ) : null}
      <p className="m-0 text-cell text-fg" data-accounts-import-summary="" role="status">
        {accounts === 0 ? 'Tick the logins to keep.' : summaryWords(accounts, seeds)}
      </p>
      {phase.kind === 'ticking' && phase.failure !== undefined ? (
        <p className="m-0 text-meta text-err" data-accounts-import-failure="" role="alert">
          {phase.failure}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          busy={saving}
          busyLabel="Saving…"
          className="min-h-[44px]"
          data-accounts-import-save=""
          disabled={saving || accounts === 0}
          icon={<Check aria-hidden="true" size={14} />}
          onClick={() => void save()}
          type="button"
          variant="primary"
        >
          Save with passkey
        </Button>
        <button className="kt-btn min-h-[44px]" disabled={saving} onClick={() => void cancel()} type="button">
          Cancel
        </button>
      </div>
    </section>
  );
}
