import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { CompactionExtras, LaunchPartSource } from '../../../contract/index.ts';

/** A rule's place among the things a ferret reads again: where the Agenda says it while it is on. */
const ORDER = 50;
const UNREADABLE = 'The rules the owner gave you could not be read just now: do not assume there are none.';

type Rules = NonNullable<AsksApiV2['rulesOf']>;
type Rule = Awaited<ReturnType<Rules>>['inForce'][number];

/**
 * The most the rules may weigh (bytes of UTF-8), and how much of a long one stands here: as on the page that prints them while the agenda is on. The text
 * stands in the command of a hook: past 10,000 letters Claude Code hands it on as a file, and past 131,072 Linux does not start the command at all.
 */
const RULES_MAX_BYTES = 3 * 1024;
const RULE_SHOWN = 260;

const isOwners = (rule: Rule): boolean => rule.writtenBy === 'owner' || rule.source === 'owner-message';
const isLong = (rule: Rule): boolean => rule.words.length > RULE_SHOWN;
const line = (rule: Rule): string =>
  `\n   - ${isLong(rule) ? `${[...rule.words].slice(0, RULE_SHOWN - 1).join('')}…` : rule.words}`;
const listed = (rules: readonly Rule[]): string => rules.map(line).join('');

/** What has room: the owner's before the ferret's own, the newest first. The first that does not fit ends the list, so none older stands there without a newer one. */
const withRoom = (inForce: readonly Rule[]): readonly Rule[] => {
  const ordered = [...inForce.filter(isOwners).toReversed(), ...inForce.filter(rule => !isOwners(rule)).toReversed()];
  let bytes = 0;
  const end = ordered.findIndex(rule => {
    bytes += Buffer.byteLength(line(rule));
    return bytes > RULES_MAX_BYTES;
  });
  return end < 0 ? ordered : ordered.slice(0, end);
};

/** What is not here whole, in numbers. No command reads the rules while the agenda is off, and the file they are in is closed to a ferret: the owner is who can say. */
const missing = (all: number, shown: readonly Rule[]): readonly string[] => {
  const leftOut = all - shown.length;
  const cut = shown.filter(isLong).length;
  if (leftOut + cut === 0) return [];
  const counts = [
    ...(leftOut === 0 ? [] : [`${leftOut} of ${all} are left out`]),
    ...(cut === 0 ? [] : [`${cut} ${cut === 1 ? 'stands' : 'stand'} here only by the beginning`]),
  ];
  return [
    `NOT ALL OF YOUR RULES STAND HERE: ${counts.join(', ')}. They hold too: when you are not sure what the owner ordered, ask the owner before you act.`,
  ];
};

/** The rules as one thing to read again: the owner's own words apart from what the ferret noted by itself. `undefined` while there are none. */
const rulesExtra = (inForce: readonly Rule[]): CompactionExtras | undefined => {
  const shown = withRoom(inForce);
  const owners = shown.filter(isOwners);
  const notes = shown.filter(rule => !isOwners(rule));
  const texts = [
    ...(owners.length === 0
      ? []
      : [`Rules the owner gave you, still in force (newest first). They never replace an approval:${listed(owners)}`]),
    ...(notes.length === 0
      ? []
      : [`Notes you wrote down for yourself. The owner did not confirm them, and they allow nothing:${listed(notes)}`]),
    ...missing(inForce.length, shown),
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
