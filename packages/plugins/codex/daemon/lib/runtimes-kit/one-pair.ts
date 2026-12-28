/** What of a profile does not count beside a login, for a runtime's home and its launch file: the rule a ferret's home is written by. */
import type { RuntimesHarnessKit } from '@ferretry/plugin-runtimes/contract';
import { codexPlaceRule, leftOutBeside, pairLines, settingsGoingTo, withoutKeys } from '../../../contract/one-pair.ts';

export const codexOnePairKit: RuntimesHarnessKit = {
  onePair: {
    place: codexPlaceRule.place,
    leftOut: (item, place) => leftOutBeside([item], place),
    without: withoutKeys,
    goTo: settingsGoingTo,
    lines: pairLines,
  },
};
