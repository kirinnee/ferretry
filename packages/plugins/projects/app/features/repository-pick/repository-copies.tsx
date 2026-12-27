/**
 * REPOSITORY COPIES: the rows of the copying, one per repository (here / copying with percent and size / next / not copied with the
 * reason), each with its own Cancel or Try again. "You can go on. This runs by itself.": no page waits, and who comes back sees the same
 * rows. When none is here the account is still linked to the project and the page says so, with "Take off" beside it (nothing is taken
 * off in silence: it may have been wanted). The caller places it; it owns no tab and no page.
 */
import { Button } from '@ferretry/app/ui';
import { Check, Lock, TriangleAlert } from 'lucide-react';
import { type CopyRow, noneHere, rowAction, rowWords } from './copies-model.ts';

export interface RepositoryCopiesProps {
  readonly rows: readonly CopyRow[];
  /** The login of the account the copies use. */
  readonly login: string;
  /** Absent = no Cancel is offered (the daemon's cancel comes later). */
  readonly onCancel?: (id: number) => void;
  /** The rows Cancel may press (absent = all): a job whose id is not known gets none. */
  readonly cancellable?: ReadonlySet<number>;
  readonly onRetry: (id: number) => void;
  /** The rows Try again may press (absent = all): a job whose account is not known gets none. */
  readonly retryable?: ReadonlySet<number>;
  /** "@x is still linked" is said only when the daemon says so (when the first question failed nothing was linked). Default: said. */
  readonly stillLinked?: boolean;
  /** Takes the account off the project; absent = the way is not offered. */
  readonly onTakeOff?: () => void;
}

export function RepositoryCopies({
  rows,
  login,
  onCancel,
  cancellable,
  onRetry,
  retryable,
  stillLinked = true,
  onTakeOff,
}: RepositoryCopiesProps) {
  return (
    <div className="grid gap-md" data-repo-copies="">
      <ul className="m-0 grid list-none divide-y divide-border-soft p-0" aria-label="Repositories being added">
        {rows.map(row => {
          const action = rowAction(row.state);
          const bad =
            row.state.kind === 'failed' ||
            row.state.kind === 'cancelled' ||
            row.state.kind === 'missing' ||
            row.state.kind === 'incomplete';
          return (
            <li
              key={row.id}
              className="flex min-h-control flex-wrap items-center justify-between gap-xs py-1"
              data-repo-copy={row.id}
              data-repo-copy-state={row.state.kind}
            >
              <span className="grid min-w-0 gap-0.5">
                <span className="truncate text-ui font-semibold">{row.name}</span>
                <span className={bad ? 'flex items-start gap-xs text-meta text-warn' : 'text-meta text-muted'}>
                  {row.state.kind === 'here' ? (
                    <Check className="mt-0.5 shrink-0 text-ok" size={14} aria-hidden="true" />
                  ) : bad ? (
                    <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
                  ) : null}
                  <span>{rowWords(row.state)}</span>
                </span>
              </span>
              {action === 'cancel' &&
              onCancel !== undefined &&
              (cancellable === undefined || cancellable.has(row.id)) ? (
                <Button size="sm" className="min-h-[44px]" onClick={() => onCancel(row.id)} data-repo-cancel={row.id}>
                  Cancel
                </Button>
              ) : action === 'retry' && (retryable === undefined || retryable.has(row.id)) ? (
                <Button size="sm" className="min-h-[44px]" onClick={() => onRetry(row.id)} data-repo-try-again={row.id}>
                  Try again
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {noneHere(rows) ? (
        stillLinked ? (
          <p className="m-0 flex flex-wrap items-center gap-xs text-meta text-muted" data-repo-still-linked="">
            <Lock size={14} aria-hidden="true" />
            <span>@{login} is still linked to this project.</span>
            {onTakeOff === undefined ? null : (
              <button
                type="button"
                className="m-0 inline-flex min-h-[44px] items-center border-0 bg-transparent p-0 text-accent underline"
                onClick={onTakeOff}
                data-repo-take-off=""
              >
                Take off
              </button>
            )}
          </p>
        ) : null
      ) : rows.some(row => row.state.kind === 'copying' || row.state.kind === 'next') ? (
        <p className="m-0 text-meta text-muted" data-repo-go-on="">
          You can go on. This runs by itself.
        </p>
      ) : null}
    </div>
  );
}
