/** What of a profile does not count beside a login, for a runtime's home and its launch file: the rule a ferret's home is written by. */
import type { RuntimesHarnessKit } from '@ferretry/plugin-runtimes/contract';
import {
  claudePlaceRule,
  dependsOnStore,
  leftOutBeside,
  pairLines,
  settingsGoingTo,
  withoutNames,
} from '../one-pair.ts';

export const claudeOnePairKit: RuntimesHarnessKit = {
  onePair: {
    place: claudePlaceRule.place,
    leftOut: (item, place) => leftOutBeside([item], place),
    dependsOnStore: item => dependsOnStore([item]),
    without: withoutNames,
    goTo: settingsGoingTo,
    lines: pairLines,
    words: ['_BASE_URL', '_RESOURCE', '_UNIX_SOCKET', 'AWS_ENDPOINT_URL', 'CLAUDE_CODE_USE_'],
  },
};
