import type { LaunchPartSource } from '@ferretry/core-ferrets/contract';

/** With this part in a launch the texts around a compaction are the map's: it holds all that the other parts would have a ferret read again. */
export const mapCompactionPart: LaunchPartSource = {
  parts: async () => [{ kind: 'compaction', reabsorb: '', map: true }],
};
