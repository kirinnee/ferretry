/** What of a profile does not count beside a login, for a runtime's home and its launch file: the rule a ferret's home is written by. */
import type { RuntimesHarnessKit } from '@ferretry/plugin-runtimes/contract';
import {
  claudePlaceRule,
  leftOutBeside,
  pairLines,
  settingsGoingTo,
  withoutNames,
} from '../../../contract/one-pair.ts';

export const claudeOnePairKit: RuntimesHarnessKit = {
  onePair: {
    place: claudePlaceRule.place,
    leftOut: (item, place) => leftOutBeside([item], place),
    without: withoutNames,
    goTo: settingsGoingTo,
    lines: pairLines,
  },
};
