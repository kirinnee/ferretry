/**
 * A project's watch controls, drawn at the FOOT of its PR list (r11 S7). A project with a linked GitHub account is
 * watched without anyone setting anything up, so the only watch control is a quiet "Stop watching" (and, once stopped,
 * one line with "Watch again"). A project with no linked account says so, with a way to link one. The phone news and the webhook live in the project's Settings (phone-news.tsx).
 *
 * Every change is one PATCH of what changed; the screen then reads again, so what is drawn is what the daemon holds. A
 * change the daemon holds for the owner (it would loosen something) is shown as the daemon worded it, never as done.
 */
import { Info } from 'lucide-react';
import { useAction } from '@ferretry/app';
import type { WatchPatch, WatchProjectView } from '../../../contract/index.ts';
import { type PullsClient, pullsApi, reasonOf } from '../../lib/client.ts';
import { EMPTY_WORDS, STOP_WATCHING_TIP } from './model.ts';

/** A quiet text button: no border, no fill, never a full row. */
const QUIET =
  'inline-flex min-h-[44px] w-fit cursor-pointer items-center gap-1 border-0 bg-transparent px-0 text-meta text-muted underline hover:text-fg';

export interface WatchControlsProps {
  readonly client: PullsClient;
  readonly view: WatchProjectView;
  /** Called after the daemon took a change, so the screen reads the truth again. */
  readonly onChanged: () => void;
}

export function WatchControls({ client, view, onChanged }: WatchControlsProps) {
  const save = useAction((patch: WatchPatch) =>
    pullsApi(client).patch({ params: { project: view.project }, body: patch }),
  );
  const busy = save.busy;
  const problem = save.error === undefined ? undefined : reasonOf(save.error);
  const held = save.answer?.held ?? [];
  // The screen reads the truth again once the daemon took the change.
  const change = (patch: WatchPatch): void => void save.run(patch).then(answer => answer !== undefined && onChanged());

  const tipId = `pulls-watch-tip-${view.project}`;
  return (
    <div className="grid gap-xs" data-pulls-watch={view.project}>
      {!view.watch && view.watchedBy === 'you' && (
        <p className="m-0 flex flex-wrap items-center gap-x-xs text-meta text-muted" data-pulls-empty="watch-off">
          <span>{EMPTY_WORDS['watch-off']}</span>
          <button
            className={QUIET}
            data-pulls-watch-again=""
            disabled={busy}
            onClick={() => change({ watch: true })}
            type="button"
          >
            Watch again
          </button>
        </p>
      )}
      {!view.watch && view.watchedBy === 'default' && (
        <p className="m-0 text-meta text-muted" data-pulls-empty="no-reader">
          {EMPTY_WORDS['no-reader']}
        </p>
      )}
      {view.watch && (
        <>
          <div>
            <button
              aria-describedby={tipId}
              className={QUIET}
              data-pulls-stop=""
              disabled={busy}
              onClick={() => change({ watch: false })}
              title={STOP_WATCHING_TIP}
              type="button"
            >
              Stop watching
              <Info aria-hidden="true" size={14} />
            </button>
            <span className="sr-only" id={tipId}>
              {STOP_WATCHING_TIP}
            </span>
          </div>
        </>
      )}
      {problem !== undefined && (
        <p className="m-0 text-meta text-err" role="alert">
          Could not change this: {problem}
        </p>
      )}
      {held.length > 0 && (
        <p className="m-0 text-meta text-warn" role="status">
          Waiting for you to confirm on the machine: {held.join(' ')}
        </p>
      )}
    </div>
  );
}
