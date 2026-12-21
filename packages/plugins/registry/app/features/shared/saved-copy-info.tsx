/** One saved registry: status, its own date and size, and one explicit way to remove this browser's copy. */
import { Button, useBusyAction } from '@ferretry/app/ui';
import { viewerTime } from '@ferretry/app';
import { useState } from 'react';
import { COPY_PRIVACY, COPY_REMOVE_NOTE } from '../../lib/saved-copies.ts';
import { revealHidden } from '../../../contract/wire/index.ts';
import { formatWhen } from '../registries/registry-sharing-model.ts';
import type { SharedRegistryView } from './shared-controller.ts';
import { savedCopyAge, savedCopySize, stoppedAnsweringLine } from './shared-screens-model.ts';
import { secondTicker, useClock } from './use-clock.ts';

const wallClock = (): Date => new Date();

export function SavedCopyInfo({
  view,
  publisherLabel,
  remove,
  onRemoved,
  onAgain,
  privacy = true,
  now = wallClock,
  compact = false,
  copiesKeepWorking = false,
}: {
  readonly view: SharedRegistryView;
  readonly publisherLabel: string;
  readonly remove?: () => Promise<string | undefined>;
  readonly onRemoved: () => void;
  readonly onAgain?: () => void;
  readonly privacy?: boolean;
  readonly now?: () => Date;
  /** Add skills keeps only a thin last-answer line; management belongs to Subscriptions. */
  readonly compact?: boolean;
  /** The person has something installed from this publisher: say, when it is not answering, that it keeps working. */
  readonly copiesKeepWorking?: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const clock = useClock(now, secondTicker, view.offline === true);
  const { run, pending, spinner, error } = useBusyAction(async () => {
    const failed = await remove?.();
    if (failed === undefined) onRemoved();
    else setProblem(failed);
  });
  const copy = view.saved;
  if (copy === undefined)
    return view.notice === undefined ? null : (
      <p className="m-0 text-meta text-muted" role="status">
        {view.notice}
      </p>
    );
  if (compact)
    return view.offline !== true ? null : (
      <div className="flex min-w-0 flex-wrap items-center gap-xs" data-saved-copy={view.registryId}>
        <p className="m-0 min-w-0 flex-1 break-words text-meta text-muted" role="status" data-saved-copy-status="">
          {revealHidden(publisherLabel)} last answered {savedCopyAge(copy.checkedAt, clock)}. Showing the copy saved{' '}
          <time dateTime={copy.savedAt}>{formatWhen(copy.savedAt)}</time>.
        </p>
        {onAgain === undefined ? null : (
          <Button type="button" size="sm" variant="ghost" onClick={onAgain}>
            Refresh
          </Button>
        )}
      </div>
    );
  return (
    <aside
      className="kt-panel flex min-w-0 flex-col gap-xs px-control-x py-2"
      aria-label="Saved copy"
      data-saved-copy={view.registryId}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-xs">
        <p className="m-0 min-w-0 flex-1 break-words text-cell text-fg" role="status" data-saved-copy-status="">
          {view.offline !== true
            ? 'Saved on this browser'
            : copiesKeepWorking
              ? stoppedAnsweringLine(revealHidden(publisherLabel), formatWhen(copy.checkedAt))
              : `${revealHidden(publisherLabel)} last answered ${savedCopyAge(copy.checkedAt, clock)}.`}
        </p>
        {view.offline !== true || onAgain === undefined ? null : (
          <Button type="button" size="sm" variant="ghost" onClick={onAgain}>
            Refresh
          </Button>
        )}
      </div>
      <p className="m-0 break-words text-meta text-muted" data-saved-copy-details="">
        {savedCopySize(copy.size)} · List from{' '}
        <time dateTime={copy.signed.manifest.issuedAt}>{formatWhen(copy.signed.manifest.issuedAt)}</time>
        {' · Saved '}
        <time dateTime={copy.savedAt}>{viewerTime(copy.savedAt)}</time>
      </p>
      {privacy ? <p className="m-0 text-meta text-muted">{COPY_PRIVACY}</p> : null}
      {view.notice === undefined ? null : (
        <p className="m-0 text-meta text-muted" role="status">
          {view.notice}
        </p>
      )}
      {problem === undefined && error === null ? null : (
        <p className="m-0 text-meta text-err" role="alert">
          {problem ?? error}
        </p>
      )}
      {remove === undefined ? null : confirming ? (
        <div className="flex min-w-0 flex-col items-start gap-xs" data-saved-copy-confirm="">
          <p className="m-0 text-meta text-muted">{COPY_REMOVE_NOTE}</p>
          <div className="flex flex-wrap gap-xs">
            <Button
              type="button"
              size="sm"
              variant="danger"
              busy={spinner}
              busyLabel="Removing…"
              disabled={pending}
              onClick={() => void run()}
              data-saved-copy-remove-yes=""
            >
              Remove
            </Button>
            <Button type="button" size="sm" disabled={pending} onClick={() => setConfirming(false)}>
              Keep saved copy
            </Button>
          </div>
        </div>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="kt-btn--flush-start self-start"
          onClick={() => setConfirming(true)}
          data-saved-copy-remove=""
        >
          Remove saved copy
        </Button>
      )}
    </aside>
  );
}
