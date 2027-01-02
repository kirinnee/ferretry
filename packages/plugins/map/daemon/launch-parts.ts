import type { CompactionExtras, LaunchPartSource } from '@ferretry/core-ferrets/contract';
import { PARTS_AT_MOST } from './lib/parts.ts';

/** What the map says around a compaction and a `/clear`, in place of every list of things to read again: it holds all of them. */
export const MAP_COMPACTION: CompactionExtras = {
  reabsorb: '',
  list: {
    keep: 'The map is added for you, do not repeat it. Summarise the work in progress, and name anything missing on the map.',
    opening: {
      compact: 'You were just compacted. This is everything you hold:',
      // No summary is left then.
      clear:
        'Your context was cleared. The work may be done in part: look at your branch and your first message before you start.',
    },
    commands: Array.from({ length: PARTS_AT_MOST }, (_, at) => `fy map --part ${at + 1}`),
    firstStep: 'First step, before anything else: run `fy map`. It lists everything you hold.',
  },
};

export const mapCompactionPart: LaunchPartSource = {
  parts: async () => [{ kind: 'compaction', ...MAP_COMPACTION }],
};
