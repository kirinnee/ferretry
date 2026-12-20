import type { Cancel, Clock } from '@ferretry/kernel/contract';
import type { ProcessState } from '@ferretry/kernel/contract/bus';
import { milliseconds } from '@ferretry/std';

/**
 * A repeating job that exists only while the Tail host is UP: `onState('up')` runs it once at once (so no tail starts up to a tick late) and arms it, any other state (and `stop`) cancels it. A
 * daemon whose host is down, parked or not there asks nothing, and a clock driven far ahead (a test's fake day) has no timer of
 * ours to fire thousands of times.
 */
export function sweepWhileUp(deps: {
  readonly clock: Pick<Clock, 'every'>;
  readonly everyMs: number;
  readonly job: () => void;
}): {
  onState(state: ProcessState): void;
  stop(): void;
} {
  let armed: Cancel | undefined;
  const stop = (): void => {
    armed?.();
    armed = undefined;
  };
  return {
    onState: state => {
      stop();
      if (state !== 'up') return;
      deps.job();
      armed = deps.clock.every(milliseconds(deps.everyMs), deps.job);
    },
    stop,
  };
}
