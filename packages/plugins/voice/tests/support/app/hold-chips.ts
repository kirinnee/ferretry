/** For a browser scene's pictures: the not-sent chip's own leaving timer never fires, so it stays while it is measured. */
import { CHIP_MS } from '../../../app/features/speaker-lock/rejected-chips.tsx';

const real = window.setTimeout.bind(window);
window.setTimeout = ((run: TimerHandler, delay?: number, ...rest: unknown[]) =>
  // The chip's timer is what is left of its time, so a little under the whole of it.
  delay !== undefined && delay > CHIP_MS - 1_000 && delay <= CHIP_MS
    ? 0
    : real(run, delay, ...rest)) as typeof window.setTimeout;
