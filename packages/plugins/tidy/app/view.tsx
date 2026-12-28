import { Button, Dialog } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useRef } from 'react';
import type { ScratchPlanView, ScratchSweepView } from '../contract/index.ts';
import { type ConfirmRow, confirmRows, confirmTitle, EMPTY_NOTE, itemsWords, type Left } from './tidy-model.ts';

/** Compact byte counts, as `fy gc` prints them. */
export function humanBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${(bytes / 1e3).toFixed(0)} kB`;
}

/** What a sweep did, and what of the shown files is still there (with the reason). */
export interface TidyReport {
  readonly sweep: ScratchSweepView;
  /** What of the shown ferrets is still there, read after the sweep; `undefined` when that read failed (nothing can be named). */
  readonly left: readonly Left[] | undefined;
}

export interface TidyViewProps {
  /** `undefined` while the plan is being read. */
  readonly plan: readonly ScratchPlanView[] | undefined;
  readonly error?: string | undefined;
  readonly sweeping: boolean;
  readonly last?: TidyReport | undefined;
  /** A line above the list: the list changed under the person's eyes, nothing was deleted. */
  readonly notice?: string | undefined;
  /** The ask: the rows the person is looking at. Absent: no dialog. */
  readonly asking?: readonly ConfirmRow[] | undefined;
  /** "Clear now": opens the ask. It deletes nothing. */
  readonly onAsk: () => void;
  readonly onKeep: () => void;
  readonly onDelete: () => void;
}

/** One row of a Settings card (the shell's `kt-groupcard`): a name and a line under it on the left, the control on the right. */
function Row({
  name,
  hint,
  control,
  eligible,
}: {
  readonly name: string;
  readonly hint?: ReactNode;
  readonly control: ReactNode;
  readonly eligible?: boolean;
}) {
  return (
    <li
      className="flex min-h-[52px] min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-1 pl-panel pr-panel"
      {...(eligible === undefined ? {} : { 'data-eligible': String(eligible) })}
    >
      <span className="flex min-w-0 flex-1 basis-40 flex-col">
        <span className="text-ui font-semibold text-fg">{name}</span>
        {hint === undefined ? null : <span className="text-meta leading-tight text-muted">{hint}</span>}
      </span>
      {control}
    </li>
  );
}

/** "Delete the files of 2 stopped ferrets?": what goes, by name, and the two answers: Keep (first, focused) and Delete. */
function ClearAsk({
  rows,
  busy,
  onKeep,
  onDelete,
}: {
  readonly rows: readonly ConfirmRow[];
  readonly busy: boolean;
  readonly onKeep: () => void;
  readonly onDelete: () => void;
}) {
  const keepRef = useRef<HTMLButtonElement | null>(null);
  // The safe answer holds the keyboard, so a stray Enter keeps. A passive effect: it runs after the Dialog took the opener's focus.
  useEffect(() => {
    keepRef.current?.focus();
  }, []);
  return (
    <Dialog
      open
      onClose={onKeep}
      title={confirmTitle(rows)}
      width="34rem"
      footer={
        <>
          <Button
            type="button"
            variant="primary"
            ref={keepRef}
            className="min-h-[44px]"
            data-tidy-keep=""
            onClick={onKeep}
          >
            Keep
          </Button>
          <Button
            type="button"
            variant="destructive"
            className="min-h-[44px]"
            data-tidy-delete=""
            disabled={busy}
            onClick={onDelete}
          >
            {busy ? 'Deleting…' : 'Delete'}
          </Button>
        </>
      }
    >
      <div className="grid min-w-0 gap-sm" data-tidy-ask="">
        <p className="m-0 text-ui font-semibold text-fg">This cannot be undone.</p>
        <ul className="m-0 grid list-none gap-sm p-0">
          {rows.map(row => (
            <li key={row.ferret} className="grid min-w-0 gap-0.5" data-tidy-ask-ferret={row.ferret}>
              <span className="text-ui font-semibold text-fg">{row.name}</span>
              <span className="mono break-all text-meta text-muted">{row.directory}</span>
              <span className="text-meta text-fg">
                {itemsWords(row.files)}, {humanBytes(row.bytes)}
              </span>
              {row.largest.length === 0 ? null : (
                <ul className="m-0 grid list-none gap-0.5 p-0 text-meta text-muted">
                  {row.largest.map(entry => (
                    <li key={entry.name} className="flex min-w-0 justify-between gap-2">
                      <span className="mono min-w-0 break-all">
                        {entry.name}
                        {entry.kind === 'directory' ? '/' : ''}
                      </span>
                      <span className="shrink-0">{humanBytes(entry.bytes)}</span>
                    </li>
                  ))}
                  {row.more === 0 ? null : <li>and {row.more} more</li>}
                </ul>
              )}
              {row.kept.map(each => (
                <span key={each.name} className="text-meta text-muted" data-tidy-ask-kept="">
                  Stays: <span className="mono">{each.name}</span>, {each.why}.
                </span>
              ))}
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}

/** Settings › Tidy: what the daemon would clear of stopped ferrets' files, and a button that asks first. */
export function TidyView({ plan, error, sweeping, last, notice, asking, onAsk, onKeep, onDelete }: TidyViewProps) {
  // What a press would take something from: a ferret holding only a link or .git has nothing to delete and is not counted.
  const eligible = plan === undefined ? [] : confirmRows(plan);
  const total = eligible.reduce((sum, each) => sum + each.bytes, 0);
  return (
    <section aria-labelledby="tidy-heading" className="flex min-w-0 flex-col" data-tidy>
      <p id="tidy-heading" className="m-0 mb-8 px-1 text-ui text-muted">
        Clears the files stopped ferrets left in their own folders, once they have been stopped for a while.
      </p>
      {error === undefined ? null : (
        <p className="m-0 mb-8 px-1 text-meta text-err" role="alert">
          {error}
        </p>
      )}
      {notice === undefined ? null : (
        <p className="m-0 mb-8 px-1 text-ui text-fg" role="status" data-tidy-notice="">
          {notice}
        </p>
      )}
      {plan === undefined ? (
        <p className="m-0 mb-8 px-1 text-ui text-muted" role="status">
          Reading what could be cleared…
        </p>
      ) : (
        <section className="mb-8 min-w-0">
          <h3 className="m-0 mb-1 px-1 text-meta font-semibold uppercase tracking-wide text-muted">Stopped ferrets</h3>
          <ul className="kt-groupcard kt-groupcard--flat m-0 list-none p-0">
            <Row
              name="Can be cleared"
              hint={
                <span data-tidy-total>
                  {eligible.length === 0
                    ? `Nothing to clear right now. ${EMPTY_NOTE}`
                    : `${humanBytes(total)} can be cleared from ${eligible.length} stopped ferret(s).`}
                </span>
              }
              control={
                <button
                  type="button"
                  className="kt-btn kt-btn--sm min-h-[44px]"
                  data-variant="primary"
                  disabled={sweeping || eligible.length === 0}
                  onClick={onAsk}
                >
                  {sweeping ? 'Clearing…' : 'Clear now'}
                </button>
              }
            />
            {plan.map(each => (
              <Row
                key={each.ferret}
                name={each.name ?? each.ferret}
                hint={each.eligible ? undefined : `(kept: ${each.reason})`}
                eligible={each.eligible}
                control={<span className="text-ui text-fg">{humanBytes(each.bytes)}</span>}
              />
            ))}
          </ul>
        </section>
      )}
      {last === undefined ? null : (
        <div className="grid gap-xs px-1" role="status" data-tidy-last>
          <p className="m-0 text-ui text-fg">
            Cleared {humanBytes(last.sweep.bytes)} from {last.sweep.ferrets} ferret(s)
            {last.left === undefined
              ? last.sweep.failures === 0
                ? '.'
                : `; ${last.sweep.failures} item(s) could not be removed (it could not be read which).`
              : last.left.length === 0
                ? '.'
                : `; ${last.left.length} item(s) are still there:`}
          </p>
          {last.left === undefined || last.left.length === 0 ? null : (
            <ul className="m-0 grid list-none gap-0.5 p-0 text-meta text-muted" data-tidy-left="">
              {last.left.map(each => (
                <li key={`${each.directory}/${each.name}`}>
                  <span className="mono break-all">{each.name}</span> ({each.ferret}): {each.why}.
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {asking === undefined ? null : <ClearAsk rows={asking} busy={sweeping} onKeep={onKeep} onDelete={onDelete} />}
    </section>
  );
}
