import { echoReference } from '../stream/echo-reference.ts';
import { sharedOutputContext } from '../stream/media-output.ts';
import { playbackLateMs } from './barge-wiring.ts';

/** How late the stamped place may be: the delay the canceller measured beyond the reported output latency (3454 fix 3). */
export function lateMs(): number | undefined {
  return playbackLateMs(sharedOutputContext()?.outputLatency, echoReference.delayMs());
}
