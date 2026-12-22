/**
 * WHAT EACH TOOL'S INSTALL IS DOING, on the "Which AI tools" page: for every tool being installed (or that failed), the one plain line of
 * HOW it gets here (the installer's own sentence, or the command it runs), the steps it really takes with the current one marked and moving
 * (the app's one busy mark), and, when it failed, why in a sentence and a Retry button. The steps come from the daemon
 * (`GET /v1/runtimes/machine/tools/install/progress`), never from a timer here: the installers report steps, not bytes, so no percentage is
 * drawn. A step that has not been reached shows no motion.
 */
import { Button } from '@ferretry/app';
import { Spinner } from '@ferretry/app/ui';
import type { ToolInstallProgress } from '@ferretry/plugin-runtimes/contract';
import type { ReactNode } from 'react';

type Item = ToolInstallProgress['items'][number];

/** The steps an install takes, in order, in words a person reads. */
export const INSTALL_STEPS = [
  { stage: 'waiting', words: 'Waiting its turn' },
  { stage: 'installing', words: 'Installing' },
  { stage: 'checking', words: 'Checking it runs' },
] as const;

/** Where a step stands for a tool: reached and left, being worked on now, or not reached. */
export type StepState = 'done' | 'now' | 'next';

/** The state of every step for one tool's stage. A failed tool shows its steps as left (no step is "now"): its sentence says what happened. */
export function stepStates(stage: Item['stage']): readonly StepState[] {
  if (stage === 'done') return INSTALL_STEPS.map(() => 'done');
  if (stage === 'failed') return INSTALL_STEPS.map(() => 'next');
  const at = INSTALL_STEPS.findIndex(step => step.stage === stage);
  return INSTALL_STEPS.map((_, index) => (index < at ? 'done' : index === at ? 'now' : 'next'));
}

/** The tools to draw: those still being installed, those that failed, and (while an install runs) those that finished, in the daemon's order. */
export const shownItems = (progress: ToolInstallProgress | null, installing: boolean): readonly Item[] =>
  (progress?.items ?? []).filter(item => item.stage === 'failed' || installing || item.stage !== 'done');

const MARK: Readonly<Record<StepState, string>> = { done: '✓', now: '', next: '·' };

export function InstallProgressList({
  items,
  labelOf,
  busy,
  onRetry,
  onGoOn,
  notes = {},
}: {
  readonly items: readonly Item[];
  readonly labelOf: (key: string) => string;
  /** An install is running: Retry waits for it. */
  readonly busy: boolean;
  readonly onRetry: (key: string) => void;
  /** Another ticked tool is here, so a failed one can be left out: the page unticks it and goes on with the rest. */
  readonly onGoOn?: (key: string) => void;
  /** One true sentence per tool, said in its card (an install that has stayed on one step: "Still installing. You can go on…"). */
  readonly notes?: Readonly<Record<string, string>>;
}): ReactNode {
  if (items.length === 0) return null;
  return (
    <ul
      className="m-0 mb-3 flex min-w-0 list-none flex-col gap-2 p-0"
      data-install-progress=""
      aria-label="Installing your AI tools"
    >
      {items.map(item => (
        <li
          key={item.harness}
          className="kt-panel flex min-w-0 flex-col gap-2 p-panel"
          data-install-item={item.harness}
          data-install-stage={item.stage}
        >
          <p className="m-0 text-row font-semibold text-fg">{labelOf(item.harness)}</p>
          <p className="m-0 text-cell leading-base text-muted" data-install-how="">
            {item.how}
          </p>
          {item.stage === 'failed' ? (
            <>
              <p className="m-0 text-cell leading-base text-warn" role="alert" data-install-failed="">
                {item.sentence ?? `${labelOf(item.harness)} could not be installed.`}
              </p>
              <div className="flex min-w-0 flex-wrap gap-2">
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => onRetry(item.harness)}
                  data-install-retry={item.harness}
                >
                  Retry
                </Button>
                {onGoOn === undefined ? null : (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => onGoOn(item.harness)}
                    data-install-go-on={item.harness}
                  >
                    {`Go on without ${labelOf(item.harness)}`}
                  </Button>
                )}
              </div>
            </>
          ) : (
            <>
              {notes[item.harness] === undefined ? null : (
                <p className="m-0 text-cell leading-base text-muted" role="status" data-install-note="">
                  {notes[item.harness]}
                </p>
              )}
              <ol className="m-0 flex min-w-0 list-none flex-col gap-1 p-0" role="status" data-install-steps="">
                {INSTALL_STEPS.map((step, index) => {
                  const state = stepStates(item.stage)[index] ?? 'next';
                  return (
                    <li
                      key={step.stage}
                      className={`flex min-w-0 items-center gap-2 text-cell ${state === 'next' ? 'text-muted' : 'text-fg'}`}
                      data-install-step={step.stage}
                      data-step-state={state}
                      {...(state === 'now' ? { 'aria-current': 'step' as const } : {})}
                    >
                      <span className="inline-flex w-4 shrink-0 justify-center" aria-hidden="true">
                        {state === 'now' ? <Spinner size={14} /> : MARK[state]}
                      </span>
                      {step.words}
                    </li>
                  );
                })}
              </ol>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
