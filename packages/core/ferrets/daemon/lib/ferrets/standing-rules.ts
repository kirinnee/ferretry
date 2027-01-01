import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { CompactionExtras, LaunchPartSource } from '../../../contract/index.ts';

/** A rule's place among the things a ferret reads again: where the Agenda says it while it is on. */
const ORDER = 50;
const UNREADABLE = 'The rules the owner gave you could not be read just now: do not assume there are none.';

type Rules = NonNullable<AsksApiV2['rulesOf']>;
type Read = Awaited<ReturnType<Rules>>;
type Rule = Read['inForce'][number];

const listed = (rules: readonly Rule[]): string => rules.map(rule => `\n   - ${rule.words}`).join('');

/** The rules as one thing to read again: what the owner approved apart from what still waits for their yes. `undefined` while there are none. */
const rulesExtra = ({ inForce, waiting }: Read): CompactionExtras | undefined => {
  const texts = [
    ...(inForce.length === 0
      ? []
      : [`Rules the owner gave you, still in force. They never replace an approval:${listed(inForce)}`]),
    ...(waiting.length === 0
      ? []
      : [
          `Rules you wrote down that wait for the owner's yes. Until then they are your own notes and allow nothing:${listed(waiting)}`,
        ]),
  ];
  if (texts.length === 0) return undefined;
  return {
    order: ORDER,
    reabsorb: texts.join('\n   '),
    keep: 'the rules in force from the owner (their words)',
    reread: 'the rules',
  };
};

/**
 * WHAT THE OWNER ORDERED STAYS IN FORCE WHEN THE AGENDA GOES OFF (maleigha, 25 Dec 2026): a wish of theirs never vanishes by a switch. While no plugin
 * tells the ferret how to read its rules (`says: 'rules'`), the rules themselves, in the owner's words, stand in what it reads again after a
 * compaction, as they were at the launch: with the agenda off none is added.
 */
export const standingRulesSource = (rulesOf: Rules | undefined): LaunchPartSource => ({
  parts: async () => [],
  after: async ({ ferret }, answered) => {
    if (rulesOf === undefined || answered.some(part => part.kind === 'compaction' && part.says === 'rules')) return [];
    const read = await rulesOf(ferret).catch(() => undefined);
    const extra =
      read === undefined || read.damaged !== undefined ? { order: ORDER, reabsorb: UNREADABLE } : rulesExtra(read);
    return extra === undefined ? [] : [{ kind: 'compaction', ...extra }];
  },
});
