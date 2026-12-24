/**
 * What a Restart that the daemon paused looks like, and the one way past it.
 *
 * The daemon refuses to restart a CLI when something the agent is running could not be shown to be
 * safe to stop. The refusal is the default and stays the default: the panel opens with Cancel focused,
 * says in plain words what is running, and offers "Restart anyway" as a separate, deliberate press.
 * That press asks the daemon again with `forceInflight`, which the daemon journals. A Restart whose
 * conversation cannot go with it is paused the same way, and "Start fresh" is its deliberate press.
 *
 * `useRestartRefusal` is shared by every surface that can restart a ferret — the header's Actions
 * menu, the ferret bar, and the transcript notice — so they cannot disagree about what a paused
 * restart looks like.
 */

import type { ContextDowngrade, FerretSummary, MoveRefusal } from '../../../contract/index.ts';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { downgradeSentence } from '../../lib/context-downgrade.ts';
import { Button } from '../../ui.ts';
import {
  type PausedRestart,
  RestartDowngradeRefused,
  RestartRefused,
  RestartUnresumable,
  restartRefusedSentence,
} from './ferret-operations.ts';

/** Whether a restart threw a pause this panel can hold. */
const isPaused = (reason: unknown): reason is PausedRestart =>
  reason instanceof RestartRefused || reason instanceof RestartDowngradeRefused || reason instanceof RestartUnresumable;

/** The words of the deliberate press for each pause, also used to report it failing. */
const anywayLabel = (held: PausedRestart): string =>
  held instanceof RestartDowngradeRefused
    ? 'Restart with the smaller window'
    : held instanceof RestartUnresumable
      ? 'Start fresh'
      : 'Restart anyway';

function RestartRefusalPanel({
  refusal,
  busy,
  failure,
  onCancel,
  onRestartAnyway,
}: {
  readonly refusal: MoveRefusal;
  readonly busy: boolean;
  readonly failure: string | null;
  readonly onCancel: () => void;
  readonly onRestartAnyway: () => void;
}) {
  const cancel = useRef<HTMLButtonElement | null>(null);
  useEffect(() => cancel.current?.focus(), []);
  const blockers = refusal.items.filter(item => item.blocks);
  const helpers = refusal.restartsWithCli;
  return (
    <section aria-label="Restart paused" className="fy-restart-refusal" data-restart-refusal="" role="alert">
      <p className="fy-restart-refusal__lead">{restartRefusedSentence(refusal)}</p>
      <ul className="fy-restart-refusal__list">
        {blockers.map((item, index) => (
          // The daemon lists items in a fixed order and nothing reorders them, so position is identity.
          // biome-ignore lint/suspicious/noArrayIndexKey: stable, append-free list
          <li data-verdict={item.verdict} key={index}>
            <span>{item.title}</span>
            {item.detail === undefined ? null : <code className="fy-restart-refusal__code">{item.detail}</code>}
            {item.age === undefined ? null : <span className="fy-restart-refusal__age">running {item.age}</span>}
          </li>
        ))}
      </ul>
      {helpers === 0 ? null : (
        <p className="fy-restart-refusal__note">
          {helpers === 1
            ? '1 helper process belongs to the agent and restarts with it.'
            : `${helpers} helper processes belong to the agent and restart with it.`}
        </p>
      )}
      <p className="fy-restart-refusal__note">
        Restarting anyway stops what is listed above. Anything it was in the middle of is lost.
      </p>
      {failure === null ? null : <p className="fy-restart-refusal__failure">{failure}</p>}
      <div className="fy-restart-refusal__foot">
        <Button data-restart-refusal-cancel="" disabled={busy} onClick={onCancel} ref={cancel} type="button">
          Cancel
        </Button>
        <Button
          data-restart-refusal-anyway=""
          disabled={busy}
          onClick={onRestartAnyway}
          type="button"
          variant="destructive"
        >
          {busy ? 'Restarting…' : 'Restart anyway'}
        </Button>
      </div>
    </section>
  );
}

/** The same pause, when the reason is a smaller context window rather than something running. */
function RestartDowngradePanel({
  downgrade,
  busy,
  failure,
  onCancel,
  onRestartAnyway,
}: {
  readonly downgrade: ContextDowngrade | null;
  readonly busy: boolean;
  readonly failure: string | null;
  readonly onCancel: () => void;
  readonly onRestartAnyway: () => void;
}) {
  const cancel = useRef<HTMLButtonElement | null>(null);
  useEffect(() => cancel.current?.focus(), []);
  return (
    <section aria-label="Restart paused" className="fy-restart-refusal" data-restart-downgrade="" role="alert">
      <p className="fy-restart-refusal__lead">{downgradeSentence(downgrade)}</p>
      <p className="fy-restart-refusal__note">
        Nothing was restarted. Restarting with the smaller window keeps the conversation, but the oldest part of it will
        no longer fit.
      </p>
      {failure === null ? null : <p className="fy-restart-refusal__failure">{failure}</p>}
      <div className="fy-restart-refusal__foot">
        <Button data-restart-refusal-cancel="" disabled={busy} onClick={onCancel} ref={cancel} type="button">
          Cancel
        </Button>
        <Button
          data-restart-refusal-anyway=""
          disabled={busy}
          onClick={onRestartAnyway}
          type="button"
          variant="destructive"
        >
          {busy ? 'Restarting…' : 'Restart with the smaller window'}
        </Button>
      </div>
    </section>
  );
}

/** The same pause, when the conversation cannot be resumed and only a new one could be started. */
function RestartUnresumablePanel({
  reason,
  busy,
  failure,
  onCancel,
  onRestartAnyway,
}: {
  readonly reason: string;
  readonly busy: boolean;
  readonly failure: string | null;
  readonly onCancel: () => void;
  readonly onRestartAnyway: () => void;
}) {
  const cancel = useRef<HTMLButtonElement | null>(null);
  useEffect(() => cancel.current?.focus(), []);
  return (
    <section aria-label="Restart paused" className="fy-restart-refusal" data-restart-unresumable="" role="alert">
      <p className="fy-restart-refusal__lead">Restart paused — the conversation can’t be resumed.</p>
      <p className="fy-restart-refusal__note">{reason}</p>
      <p className="fy-restart-refusal__note">
        Starting fresh relaunches the CLI with a new, empty conversation. The old one stays on disk.
      </p>
      {failure === null ? null : <p className="fy-restart-refusal__failure">{failure}</p>}
      <div className="fy-restart-refusal__foot">
        <Button data-restart-refusal-cancel="" disabled={busy} onClick={onCancel} ref={cancel} type="button">
          Cancel
        </Button>
        <Button
          data-restart-refusal-anyway=""
          disabled={busy}
          onClick={onRestartAnyway}
          type="button"
          variant="destructive"
        >
          {busy ? 'Restarting…' : 'Start fresh'}
        </Button>
      </div>
    </section>
  );
}

/**
 * Holds one paused restart. `capture` takes whatever a restart threw: a refusal that names what is
 * running is held and answers true, so the caller treats the restart as handled and shows `panel`;
 * anything else answers false and stays the caller's to report, and so does a refusal that finds the
 * surface gone (a drawer put away meanwhile), where no panel can be drawn.
 */
export function useRestartRefusal(
  publish: (view: FerretSummary) => void,
  /** What the held refusal is about; a different one drops it. */
  scope: string,
  /** Hears a failure nobody can see in the panel any more: the surface that drew it is gone. */
  whenGone?: (reason: unknown) => void,
): {
  readonly capture: (reason: unknown) => boolean;
  readonly panel: ReactNode;
} {
  const [held, setHeld] = useState<PausedRestart | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const drawn = useRef(true);
  useEffect(() => {
    drawn.current = true;
    return () => {
      drawn.current = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scope is the reset trigger
  useEffect(() => {
    setHeld(null);
    setBusy(false);
    setFailure(null);
  }, [scope]);
  const capture = useCallback((reason: unknown): boolean => {
    if (!isPaused(reason) || !drawn.current) return false;
    setHeld(reason);
    setFailure(null);
    return true;
  }, []);
  const restartAnyway = (): void => {
    if (held === null || busy) return;
    setBusy(true);
    setFailure(null);
    held
      .restartAnyway()
      .then(view => {
        setHeld(null);
        publish(view);
      })
      .catch((reason: unknown) => {
        // Confirming one refusal can meet the other: the panel then asks the second question, with the
        // first answer already kept, rather than reporting a failure.
        if (!drawn.current) whenGone?.(reason);
        else if (isPaused(reason)) setHeld(reason);
        else setFailure(`${anywayLabel(held)} failed: ${reason instanceof Error ? reason.message : String(reason)}`);
      })
      .finally(() => setBusy(false));
  };
  const panel =
    held === null ? null : held instanceof RestartUnresumable ? (
      <RestartUnresumablePanel
        busy={busy}
        failure={failure}
        onCancel={() => setHeld(null)}
        onRestartAnyway={restartAnyway}
        reason={held.reason}
      />
    ) : held instanceof RestartDowngradeRefused ? (
      <RestartDowngradePanel
        busy={busy}
        downgrade={held.downgrade}
        failure={failure}
        onCancel={() => setHeld(null)}
        onRestartAnyway={restartAnyway}
      />
    ) : (
      <RestartRefusalPanel
        busy={busy}
        failure={failure}
        onCancel={() => setHeld(null)}
        onRestartAnyway={restartAnyway}
        refusal={held.refusal}
      />
    );
  return { capture, panel };
}
