/**
 * WHAT IS LEFT ON THE MACHINE'S ANTIGRAVITY SIGN-IN, where a person looks for it: a card on the Logins list and a block under Status. The
 * lines are the sign-in panel's (`usage-lines.tsx`) and the reading is the same one, so the three can never say different numbers.
 *
 *   - The last numbers stand there at once, with their time; the new ones take their place when they come. The page waits for nothing.
 *   - It asks once when it is drawn: no timer. The daemon asks agy at most once a minute for all lists (`daemon/lib/usage.ts`).
 *   - Nothing is drawn where nobody can say that the machine is signed in, or where the read is refused: no empty row, no guess.
 *   - Signed in and no answer: the daemon's own sentence, beside the last numbers where there are any.
 */
import { readAgoWords } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useState } from 'react';
import { ANTIGRAVITY, type AntigravityLeft } from '../../contract/index.ts';
import { AntigravityUsageLines } from './usage-lines.tsx';

const NAME = 'Google Antigravity';

const saysSomething = (left: AntigravityLeft): boolean => left.last !== undefined || left.reason !== undefined;

export function AntigravityLeftPanel({
  read,
  look,
  onShown,
  clock = () => Date.now(),
}: {
  readonly read: (look: 'held' | 'now') => Promise<AntigravityLeft>;
  /** A card like a login's own, or a block like a maker's. */
  readonly look: 'list' | 'status';
  /** Told the tool's key and whether anything is drawn, so the page counts it and does not also say that it has no numbers. */
  readonly onShown?: (tool: string, shown: boolean) => void;
  readonly clock?: () => number;
}): ReactNode {
  const [left, setLeft] = useState<AntigravityLeft>({});
  // biome-ignore lint/correctness/useExhaustiveDependencies: one look each time it is drawn; a new callback or clock is no reason to ask again
  useEffect(() => {
    let live = true;
    let fresh = false;
    const take = (next: AntigravityLeft, now: boolean): void => {
      // What was held never takes the place of the new answer, whichever comes first.
      if (!live || (fresh && !now)) return;
      fresh ||= now;
      setLeft(next);
      onShown?.(ANTIGRAVITY, saysSomething(next));
    };
    // A failed read says nothing new: what stands there keeps its time.
    void read('held').then(
      next => take(next, false),
      () => undefined,
    );
    void read('now').then(
      next => take(next, true),
      () => undefined,
    );
    return () => {
      live = false;
      onShown?.(ANTIGRAVITY, false);
    };
  }, []);
  if (!saysSomething(left)) return null;
  const { last, reason } = left;
  const body = (
    <>
      {reason === undefined ? null : (
        <p className="m-0 text-cell leading-base text-muted" data-antigravity-no-answer="">
          {reason}
        </p>
      )}
      {last === undefined ? null : (
        <>
          <AntigravityUsageLines usage={{ state: 'read', groups: last.groups }} now={clock()} />
          <p className="m-0 text-meta text-muted" data-antigravity-read="">
            {readAgoWords(last.at, clock())}
          </p>
        </>
      )}
    </>
  );
  if (look === 'status')
    return (
      <section aria-label={NAME} className="fy-status__maker" data-antigravity-look="status">
        <div className="fy-status__head">
          <h2 className="fy-status__h">{NAME}</h2>
          <span className="fy-status__count">1 login</span>
        </div>
        {body}
      </section>
    );
  return (
    <div className="kt-panel flex min-w-0 items-start gap-3 p-panel" data-antigravity-look="list">
      {/* No answer: nobody knows whether it is still signed in, so neither the green nor the words claim it. */}
      <span
        aria-hidden="true"
        className={`mt-1 shrink-0 leading-none ${reason === undefined ? 'text-ok' : 'text-muted'}`}
      >
        {reason === undefined ? '●' : '◌'}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <p className="m-0 break-words text-row font-semibold text-fg">{NAME}</p>
        <p className="m-0 text-cell text-muted">
          {reason === undefined ? 'Signed in, once for the whole machine' : 'One sign-in for the whole machine'}
        </p>
        {body}
      </div>
    </div>
  );
}
