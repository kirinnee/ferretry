/** The line above the composer while a lost call waits for its next try: why, and in how many seconds. */
import { useEffect, useState } from 'react';
import { TOO_MANY_CONNECTIONS } from '../lib/stream/end-sentence.ts';

export interface RetryWait {
  /** How long until the next try. */
  readonly ms: number;
  /** The connection was refused because there are too many just now, not lost. */
  readonly crowded: boolean;
}

/** A short wait is over before it is read: the line is for a wait worth explaining, and for one with a reason of its own. */
const WORTH_SAYING_MS = 5_000;
const secondsOf = (ms: number): number => Math.ceil(ms / 1_000);

export function RetryNote({ wait, machine }: { readonly wait: RetryWait; readonly machine: string }) {
  const [left, setLeft] = useState(secondsOf(wait.ms));
  useEffect(() => {
    setLeft(secondsOf(wait.ms));
    const timer = setInterval(() => setLeft(seconds => Math.max(0, seconds - 1)), 1_000);
    return () => clearInterval(timer);
  }, [wait]);
  if (!wait.crowded && wait.ms < WORTH_SAYING_MS) return null;
  return (
    <p className="fy-voice-mode-notice" data-voice-mode-retry-wait="" role="status">
      <span>
        {wait.crowded ? TOO_MANY_CONNECTIONS : `Lost ${machine}.`}
        {/* The seconds are for the eye: read out, every one of them would interrupt. */}
        <span aria-hidden="true">{left === 0 ? ' Trying again now.' : ` Trying again in ${left} s.`}</span>
      </span>
    </p>
  );
}
