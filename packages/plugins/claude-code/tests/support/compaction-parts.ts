import type { LaunchPart } from '@ferretry/core-ferrets/contract';
import { compactionExtrasOf } from '@ferretry/core-ferrets/contract';
import { claudeCompactionHooks } from '../../daemon/lib/harness/compaction.ts';

/** What Agenda and Topics hand the launch of a lead, in the words each owns (`daemon/lib/launch-parts.ts` and `daemon/launch-parts.ts`). */
export const AGENDA_ADDS: readonly LaunchPart[] = [
  {
    kind: 'compaction',
    order: 50,
    reabsorb: 'Your rules, if you have any: `fy agenda rules` prints the ones in force.',
    page: 'Your rules in force are printed below, as of now; `fy agenda rules` prints them again.',
    keep: 'the rules in force from the owner (their ids and words)',
    reread: 'the rules',
    says: 'rules',
  },
  {
    kind: 'compaction',
    order: 51,
    reabsorb:
      'Your topics, if you have any: `fy topic ls` marks yours; `fy topic show <id>` for each of yours, `fy topic agenda show <id>` for each item.',
    page: '',
    keep: 'your topic ids',
  },
  {
    kind: 'compaction',
    order: 52,
    reabsorb:
      'Your other open agenda items: `fy agenda ls`, then `fy agenda show <id>` for each. `fy agenda all` prints everything you hold open on one page.',
    page: 'Everything you hold open for the owner is printed there too; `fy agenda all` prints the page again.',
    keep: 'your open agenda item ids',
    reread: 'the agenda',
  },
];

const hooks = claudeCompactionHooks(compactionExtrasOf(AGENDA_ADDS));
/** The three commands of a launch with the agenda on. */
export const AGENDA_REABSORB_COMMAND = hooks.SessionStart[0]?.hooks[0]?.command ?? '';
export const AGENDA_CLEAR_COMMAND = hooks.SessionStart[1]?.hooks[0]?.command ?? '';
export const AGENDA_KEEP_COMMAND = hooks.PreCompact[0]?.hooks[0]?.command ?? '';
