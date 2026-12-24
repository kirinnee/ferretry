/** Move one ferret onto another account or model of its own harness. */

import { ServerCog } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { FerretSummary } from '../../../contract/index.ts';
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
  | { readonly status: 'ready'; readonly summary: FerretSummary }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'moved'; readonly summary: FerretSummary; readonly notice: string };

export function MovePage({ client, ferret, slot, onClose }: MovePageProps) {
  const headingId = useId().replace(/:/gu, '');
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  // Set by Try again, spent by the very next read: only that one is the person's press.
  const pressed = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is the deliberate re-read trigger
  useEffect(() => {
    let current = true;
    setLoad({ status: 'loading' });
    const press = readPress(pressed.current);
    pressed.current = false;
    readFerret(client, ferret, press)
      .then(summary => {
        if (current) setLoad({ status: 'ready', summary });
      })
      .catch((reason: unknown) => {
        if (current) setLoad({ status: 'failed', message: moveCallFailure(reason).message });
      });
    return () => {
      current = false;
    };
  }, [client, ferret, attempt]);

  const moved = useCallback(
    (summary: FerretSummary, notice: string) => setLoad({ status: 'moved', summary, notice }),
    [],
  );

  const summary = load.status === 'ready' || load.status === 'moved' ? load.summary : null;

  return (
    <main aria-labelledby={headingId} className="flex min-h-0 flex-1 flex-col bg-surface" data-move-page="">
      {/* On a phone the menu button hangs over the start of this first row (the frame's `--chat-menu-w`, `--chat-head-h`):
          the first row (icon and name) leaves room for it; the line under it keeps the page's own gutter. Wider than a phone
          nothing changes. */}
      <div className="shrink-0 border-b border-border-soft px-panel pb-row-y pt-4 max-[767.98px]:pt-0">
        <div className="flex items-center gap-sm max-[767.98px]:min-h-[var(--chat-head-h,0px)] max-[767.98px]:ps-[max(0px,calc(var(--chat-menu-w,0px)-var(--pad-panel)))]">
          <ServerCog aria-hidden="true" className="text-accent" size={16} />
          <h1 id={headingId} className="m-0 font-display text-title font-semibold tracking-display text-fg">
            Move {summary === null ? 'ferret' : summary.name}
          </h1>
        </div>
        <p className="mt-1 text-ui leading-base text-muted">Relaunch this conversation on another account or model.</p>
      </div>

      {load.status === 'loading' ? (
        <Loading kind="bar" label="Reading the ferret…" />
      ) : load.status === 'failed' ? (
        <section className="m-4 rounded-panel border border-err bg-surface-2 p-4" data-move-failed="" role="alert">
          <p className="m-0 break-words text-ui leading-base text-err">{load.message}</p>
          <div className="mt-3 flex gap-sm">
            <Button
              onClick={() => {
                pressed.current = true;
                setAttempt(count => count + 1);
              }}
              type="button"
            >
              Try again
            </Button>
            <Button onClick={onClose} type="button">
              Back
            </Button>
          </div>
        </section>
      ) : load.status === 'moved' ? (
        <section className="m-4 rounded-panel border border-border bg-surface-2 p-4" data-move-done="" role="status">
          <p className="m-0 text-title font-semibold text-fg">{load.notice}</p>
          <p className="mt-1 text-ui leading-base text-muted">
            {load.summary.name} is relaunching on {load.summary.runtime ?? 'its new account'}.
          </p>
          <Button className="mt-3 min-h-[44px]" data-move-open="" onClick={onClose} type="button" variant="primary">
            Back to {load.summary.name}
          </Button>
        </section>
      ) : !isAccountMovable(load.summary) ? (
        <section
          className="m-4 rounded-panel border border-border bg-surface-2 p-4"
          data-move-unsupported=""
          role="status"
        >
          <p className="m-0 text-ui leading-base text-muted">
            Moving a ferret between accounts is not offered for the {load.summary.harness} harness yet.
          </p>
          <Button className="mt-3" onClick={onClose} type="button">
            Back
          </Button>
        </section>
      ) : (
        <ChangeAccount
          move={(target, requestId) => moveFerret(client, ferret, target, requestId)}
          onCancel={onClose}
          onMoved={next => moved(next, `Moved to ${next.runtime ?? 'the new account'}.`)}
          slot={slot}
          summary={load.summary}
        />
      )}
    </main>
  );
}
