/** What of a profile does not count beside a login, for a runtime's home and its launch file: the rule a ferret's home is written by. */
import type { RuntimesHarnessKit } from '@ferretry/plugin-runtimes/contract';
import { codexPlaceRule, dependsOnStore, leftOutBeside, pairLines, settingsGoingTo, withoutKeys } from '../one-pair.ts';

export const codexOnePairKit: RuntimesHarnessKit = {
  onePair: {
    place: codexPlaceRule.place,
    leftOut: (item, place) => leftOutBeside([item], place),
    dependsOnStore: item => dependsOnStore([item]),
    without: withoutKeys,
    goTo: settingsGoingTo,
    lines: pairLines,
    words: ['base_url', 'model_provider'],
  },
};
