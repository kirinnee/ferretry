import type { LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';

/**
 * What a LEAD reads again of its loop after its context was compacted (samantha's words), only while Loops is on. The ferrets of a loop get their
 * whole order at each start and have nothing to read again. No `'` and no `%` in the words: Claude prints them through `printf '…'`.
 */
export const LOOP_COMPACTION = {
  kind: 'compaction',
  order: 20,
  reabsorb:
    'If your task runs in a loop: `fy round status <task id>` says where it stands. The loop builds and reviews it by itself; do not build beside it.',
  keep: 'whether your task runs in a loop',
  reread: 'the loop',
} as const satisfies LaunchPart;

export const loopCompactionParts = (): LaunchPartSource => ({
  parts: async ({ role }): Promise<readonly LaunchPart[]> => (role === 'lead' ? [LOOP_COMPACTION] : []),
});
