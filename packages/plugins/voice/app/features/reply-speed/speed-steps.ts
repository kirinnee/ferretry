import type { SpeedStep } from '../../../contract/index.ts';

/** The speeds one press or one spoken word moves between: a step a person hears, up to four times. */
const STEPS = [0.8, 1, 1.2, 1.5, 2, 2.5, 3, 3.5, 4] as const;
const FASTEST = STEPS[STEPS.length - 1] ?? 4;

/** The speed after `step` from `now` (which may lie between two steps: the slider in Settings has finer ones). It stays at the ends. */
export function steppedSpeed(now: number, step: SpeedStep): number {
  if (step === 'normal') return 1;
  if (step === 'faster') return STEPS.find(each => each > now + 0.01) ?? FASTEST;
  return STEPS.findLast(each => each < now - 0.01) ?? STEPS[0];
}

/** What the button in a call goes to: the next faster step, and after the fastest back to normal. */
export const nextSpeed = (now: number): number => (now >= FASTEST ? 1 : steppedSpeed(now, 'faster'));
