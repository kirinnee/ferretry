/** For a browser scene's pictures: the not-sent chip's own leaving timer never fires, so it stays while it is measured. */
import { CHIP_MS } from '../../../app/features/speaker-lock/rejected-chips.tsx';

const real = window.setTimeout.bind(window);
window.setTimeout = ((run: TimerHandler, delay?: number, ...rest: unknown[]) =>
  delay === CHIP_MS ? 0 : real(run, delay, ...rest)) as typeof window.setTimeout;
