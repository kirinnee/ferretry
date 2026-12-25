import type { CompactionExtras, LaunchPartSource } from '@ferretry/core-ferrets/contract';

/** What a lead reads again of its topics after a compaction. The page of `fy agenda all` holds them, so the line falls away where it is printed. */
export const TOPICS_COMPACTION: CompactionExtras = {
  order: 51,
  reabsorb:
    'Your topics, if you have any: `fy topic ls` marks yours; `fy topic show <id>` for each of yours, `fy topic agenda show <id>` for each item.',
  page: '',
  keep: 'your topic ids',
};

/** The one piece Topics adds to a launch (`launch.parts`); a helper keeps no topics. */
export const topicsCompactionPart: LaunchPartSource = {
  parts: async ({ role }) => (role === 'lead' ? [{ kind: 'compaction', ...TOPICS_COMPACTION }] : []),
};
