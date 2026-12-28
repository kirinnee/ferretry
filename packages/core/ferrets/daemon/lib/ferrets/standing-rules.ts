import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { CompactionExtras, LaunchPartSource } from '../../../contract/index.ts';

/** A rule's place among the things a ferret reads again: where the Agenda says it while it is on. */
const ORDER = 50;
const UNREADABLE = 'The rules the owner gave you could not be read just now: do not assume there are none.';

type Rules = NonNullable<AsksApiV2['rulesOf']>;
type Rule = Awaited<ReturnType<Rules>>['inForce'][number];

const listed = (rules: readonly Rule[]): string => rules.map(rule => `\n   - ${rule.words}`).join('');

/** The rules as one thing to read again: the owner's own words apart from what the ferret noted by itself. `undefined` while there are none. */
const rulesExtra = (inForce: readonly Rule[]): CompactionExtras | undefined => {
  const isOwners = (rule: Rule) => rule.writtenBy === 'owner' || rule.source === 'owner-message';
  const owners = inForce.filter(isOwners);
  const notes = inForce.filter(rule => !isOwners(rule));
  const texts = [
    ...(owners.length === 0
      ? []
      : [`Rules the owner gave you, still in force. They never replace an approval:${listed(owners)}`]),
    ...(notes.length === 0
      ? []
      : [`Notes you wrote down for yourself. The owner did not confirm them, and they allow nothing:${listed(notes)}`]),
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
      read === undefined || read.damaged !== undefined
        ? { order: ORDER, reabsorb: UNREADABLE }
        : rulesExtra(read.inForce);
    return extra === undefined ? [] : [{ kind: 'compaction', ...extra }];
  },
});
