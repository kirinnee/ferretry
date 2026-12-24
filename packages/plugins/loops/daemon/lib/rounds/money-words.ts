import type { MoneyStop } from './money-store.ts';

export const SPEC_MONEY_RECOVERY =
  'Approve a new spec with a higher amount, then allow the run again on this page, then choose More rounds. What this task used today counts toward it.';

/** One way on for the saved cause; older stops without a source keep their former reading. */
export function moneyHoldSentence(stop: MoneyStop | undefined, fallback = 'This run stopped for money.'): string {
  return `${stop?.sentence ?? fallback} ${stop?.setBy === 'spec' ? SPEC_MONEY_RECOVERY : 'Allow more money, or take this ferret out of the run from the app on a paired device.'}`;
}
