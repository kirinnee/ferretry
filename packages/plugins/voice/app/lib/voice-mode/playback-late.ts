import { echoReference } from '../stream/echo-reference.ts';

/**
 * How late the stamped place may be (ms): the delay the page's echo canceller has converged on between what the output clock says
 * was playing and what the microphone heard (element buffering, an output delay the browser does not report). It is on top of a
 * reported `outputLatency`, which the player already takes off the place, so the reported latency is never added again. Until the
 * canceller has measured, this is `undefined` and the window keeps its full default back edge (`UNKNOWN_LATE_MS`) whatever the
 * browser reports: a reported latency alone says nothing about the element's own buffering, so it must not shrink a cold window
 * (review 3454 r4: 150 ms reported, 250 ms buffered).
 */
export function lateMs(): number | undefined {
  return echoReference.delayMs();
}
