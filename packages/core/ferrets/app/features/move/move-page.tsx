/** Move one ferret onto another login or model of its own kind of CLI. */

import { ServerCog } from 'lucide-react';
import { isOver, keptFirst, sameAnswer } from '@ferretry/app';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { type FerretSummary, harnessProductName } from '../../../contract/index.ts';
import type { FerretsClient } from '../../lib/client.ts';
import { Button, Loading, readPress } from '../../ui.ts';
import type { RenderAccountSlot } from './account-slot.tsx';
import { ChangeAccount, isAccountMovable } from './change-account.tsx';
import { moveCallFailure } from './call-failure.ts';
import { moveFerret, readFerret } from './move-api.ts';

export interface MovePageProps {
  readonly client: FerretsClient;
  /** The ferret id (the screen's `ferret` parameter). */
  readonly ferret: string;
  readonly slot: RenderAccountSlot;
  /** Back to the ferret. */
  readonly onClose: () => void;
}

type Load =
  | { readonly status: 'loading' }
  /** `old`: why the machine could not be asked again; the page then stands on what this device kept. */
  | {
      readonly status: 'ready';
      readonly summary: FerretSummary;
      readonly old?: string;
      /** The ferret runs on something else than the page first said: the form began again with that. */
      readonly changed?: true;
    }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'moved'; readonly summary: FerretSummary; readonly notice: string };

/** Whether a move read off one summary is the move read off the other. */
const movesTheSame = (now: FerretSummary, drawn: FerretSummary): boolean =>
  now.harness === drawn.harness && now.runtime === drawn.runtime && now.model === drawn.model;

const CHANGED = 'This ferret has changed meanwhile. Look at it once more, then press Move.';

export function MovePage({ client, ferret, slot, onClose }: MovePageProps) {
  const headingId = useId().replace(/:/gu, '');
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  // Set by Try again, spent by the very next read: only that one is the person's press.
  const pressed = useRef(false);
  // The machine's own answer about this ferret. The page may stand on what this device kept of it; a move waits for this.
  const answered = useRef<Promise<FerretSummary>>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is the deliberate re-read trigger
  useEffect(() => {
    let current = true;
    setLoad({ status: 'loading' });
    const press = readPress(pressed.current);
    pressed.current = false;
    const answer = keptFirst(
      client,
      from => readFerret(from, ferret, press),
      kept => current && setLoad(drawn => (drawn.status === 'loading' ? { status: 'ready', summary: kept } : drawn)),
    );
    answered.current = answer;
    answer
      .then(summary => {
        if (current)
          setLoad(drawn =>
            drawn.status === 'moved' ||
            (drawn.status === 'ready' && drawn.old === undefined && sameAnswer(drawn.summary, summary))
              ? drawn
              : {
                  status: 'ready',
                  summary,
                  ...(drawn.status === 'ready' && !movesTheSame(drawn.summary, summary) ? { changed: true } : {}),
                },
          );
      })
      .catch((reason: unknown) => {
        if (!current) return;
        const { message } = moveCallFailure(reason);
        setLoad(drawn =>
          drawn.status === 'ready' && !isOver(reason) ? { ...drawn, old: message } : { status: 'failed', message },
        );
      });
    return () => {
      current = false;
    };
  }, [client, ferret, attempt]);

  const moved = useCallback(
    (summary: FerretSummary, notice: string) => setLoad({ status: 'moved', summary, notice }),
    [],
  );

  const again = (): void => {
    pressed.current = true;
    setAttempt(count => count + 1);
  };
  const summary = load.status === 'ready' || load.status === 'moved' ? load.summary : null;

  return (
    <main aria-labelledby={headingId} className="flex min-h-0 flex-1 flex-col" data-move-page="">
      {/* On a phone the menu button hangs over the start of this first row (the frame's `--chat-menu-w`, `--chat-head-h`):
          the first row (icon and name) leaves room for it; the line under it keeps the page's own gutter. Wider than a phone
          nothing changes. */}
      <div className="shrink-0 px-panel pb-row-y pt-4 max-[767.98px]:pt-0">
        <div className="mx-auto w-full max-w-2xl">
          <div className="flex items-center gap-sm max-[767.98px]:min-h-[var(--chat-head-h,0px)] max-[767.98px]:ps-[max(0px,calc(var(--chat-menu-w,0px)-var(--pad-panel)))]">
            <ServerCog aria-hidden="true" className="shrink-0 text-accent" size={16} />
            <h1
              id={headingId}
              className="m-0 min-w-0 break-words font-display text-title font-semibold tracking-display text-fg"
            >
              {summary === null ? 'Move ferret' : `Move ${summary.name} to another login`}
            </h1>
          </div>
        </div>
      </div>

      {load.status === 'ready' && load.old !== undefined ? (
        <div
          className="mx-auto flex w-[calc(100%-2*var(--pad-panel))] max-w-2xl flex-wrap items-center gap-sm"
          data-move-old=""
          role="status"
        >
          <p className="m-0 min-w-0 break-words text-ui leading-base text-warn">
            This is what was read last. {load.old}
          </p>
          <Button onClick={again} type="button">
            Try again
          </Button>
        </div>
      ) : null}
      {load.status === 'ready' && load.changed === true ? (
        <p
          className="mx-auto my-0 w-[calc(100%-2*var(--pad-panel))] max-w-2xl break-words text-ui leading-base text-warn"
          data-move-changed=""
          role="status"
        >
          {CHANGED}
        </p>
      ) : null}
      {load.status === 'loading' ? (
        <Loading kind="bar" label="Reading the ferret…" />
      ) : load.status === 'failed' ? (
        <section
          className="mx-auto my-4 w-[calc(100%-2*var(--pad-panel))] max-w-2xl rounded-panel border border-err bg-surface-2 p-4"
          data-move-failed=""
          role="alert"
        >
          <p className="m-0 break-words text-ui leading-base text-err">{load.message}</p>
          <div className="mt-3 flex gap-sm">
            <Button onClick={again} type="button">
              Try again
            </Button>
            <Button onClick={onClose} type="button">
              Back
            </Button>
          </div>
        </section>
      ) : load.status === 'moved' ? (
        <section
          className="mx-auto my-4 w-[calc(100%-2*var(--pad-panel))] max-w-2xl rounded-panel border border-border bg-surface-2 p-4"
          data-move-done=""
          role="status"
        >
          <p className="m-0 text-title font-semibold text-fg">{load.notice}</p>
          <p className="mt-1 text-ui leading-base text-muted">
            {load.summary.name} is starting again on {load.summary.runtime ?? 'the new login'}.
          </p>
          <Button className="mt-3 min-h-[44px]" data-move-open="" onClick={onClose} type="button" variant="primary">
            Back to {load.summary.name}
          </Button>
        </section>
      ) : !isAccountMovable(load.summary) ? (
        <section
          className="mx-auto my-4 w-[calc(100%-2*var(--pad-panel))] max-w-2xl rounded-panel border border-border bg-surface-2 p-4"
          data-move-unsupported=""
          role="status"
        >
          <p className="m-0 text-ui leading-base text-muted">
            Moving to another login is not offered for {harnessProductName(load.summary.harness)} yet.
          </p>
          <Button className="mt-3" onClick={onClose} type="button">
            Back
          </Button>
        </section>
      ) : (
        <ChangeAccount
          // The form begins with the login and the model the ferret runs on, so it begins again when those are others.
          key={JSON.stringify([load.summary.harness, load.summary.runtime, load.summary.model])}
          move={async (target, requestId) => {
            const now = await answered.current;
            // The page may stand on what was read before: a move that rests on something else than what is true now is not sent.
            if (now !== null && !movesTheSame(now, load.summary))
              throw new Error(CHANGED);
            return await moveFerret(client, ferret, target, requestId);
          }}
          onCancel={onClose}
          onMoved={next => moved(next, `Moved to ${next.runtime ?? 'the new login'}.`)}
          slot={slot}
          summary={load.summary}
        />
      )}
    </main>
  );
}
