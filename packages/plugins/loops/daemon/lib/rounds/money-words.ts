import type { MoneyStop } from './money-store.ts';

import { SPEC_MONEY_RECOVERY } from '../../../contract/money-words.ts';
export { SPEC_MONEY_RECOVERY } from '../../../contract/money-words.ts';

/** One way on for the saved cause; older stops without a source keep their former reading. */
export function moneyHoldSentence(stop: MoneyStop | undefined, fallback = 'This run stopped for money.'): string {
  return `${stop?.sentence ?? fallback} ${stop?.setBy === 'spec' ? SPEC_MONEY_RECOVERY : 'Allow more money, or take this ferret out of the run from the app on a paired device.'}`;
}
