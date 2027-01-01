import type { Rule } from '../../../contract/rules.ts';

/**
 * WHO IS TOLD WHEN A RULE CHANGES, and in whose words. Both texts are made by the daemon from the stored words, quoted, on one line
 * (the words were refused at write if they held a line break, a control or an invisible character): a rule can draw no heading and no
 * second rule. A failed notice never undoes or blocks the change: the caller catches it and the change stands.
 */

/** The two ways out: a message typed into the ferret (queued while it is not running), and a quiet notice for the owner. */
export interface RuleNotices {
  /** Typed into the ferret once per `sendId`; held until it comes back when it is not running. */
  toFerret(ferret: string, text: string, sendId: string): Promise<void>;
  /** One quiet notice on the owner's agenda: no sound, no item to answer. */
  toOwner(notice: {
    readonly ferret: string;
    readonly title: string;
    readonly body: string;
    readonly key: string;
  }): Promise<void>;
}

const quote = (words: string): string => `"${words}"`;

/** What the ferret is told when the owner removes a rule. */
export const removedByOwnerText = (rule: Pick<Rule, 'id' | 'words'>): string =>
  `The owner removed your rule ${rule.id}: ${quote(rule.words)}. It no longer holds.`;

/** What the ferret is told when the owner says yes: one rule by its words, several by their numbers (it wrote them down itself). */
export const approvedByOwnerText = (rules: readonly Pick<Rule, 'id' | 'words' | 'replaces'>[]): string => {
  const [only] = rules;
  const taken = rules.flatMap(rule => (rule.replaces === undefined ? [] : [rule.replaces]));
  const ends = taken.length === 0 ? '' : ` ${taken.join(', ')} no longer ${taken.length === 1 ? 'holds' : 'hold'}.`;
  return rules.length === 1 && only !== undefined
    ? `The owner approved your rule ${only.id}: ${quote(only.words)}. It holds from now on.${ends}`
    : `The owner approved your rules ${rules.map(rule => rule.id).join(', ')}. They hold from now on.${ends}`;
};

/** What the ferret is told when the owner changes a rule's words. */
export const changedByOwnerText = (old: Pick<Rule, 'id' | 'words'>, fresh: Pick<Rule, 'id' | 'words'>): string =>
  `The owner changed your rule ${old.id}: ${quote(old.words)} is now ${fresh.id}: ${quote(fresh.words)}.`;

/** The quiet notice for the owner when a ferret writes down, replaces or drops a rule. */
export function ferretChangedNotice(
  ferret: string,
  change: 'added' | 'replaced' | 'dropped',
  now: Pick<Rule, 'id' | 'words' | 'approvedAt' | 'replaces'>,
  before?: Pick<Rule, 'id' | 'words'>,
): { readonly title: string; readonly body: string } {
  // The reference form (`:<ferret>`) is read by the app as that ferret's callsign and title, as every other notice names one.
  const who = `:${ferret}`;
  if (change === 'added')
    return {
      title: 'A ferret wrote down a rule',
      body: `${who} wrote down ${now.id} as a rule: ${quote(now.words)}. It waits for your yes, under Rules beside its chat.`,
    };
  if (change === 'dropped')
    return {
      title: 'A ferret dropped a rule',
      // A rule the owner said yes to is said to have been one: dropping it is not the same as dropping a note.
      body: `${who} dropped its rule ${now.id}${now.approvedAt === undefined ? '' : ', which you had approved'}: ${quote(now.words)}.`,
    };
  if (now.replaces !== undefined && now.replaces === before?.id)
    return {
      title: 'A ferret wants to change a rule',
      body: `${who} wants to change its rule ${before.id}: ${quote(before.words)} would be ${now.id}: ${quote(now.words)}. It waits for your yes, under Rules beside its chat; until then ${before.id} holds.`,
    };
  return {
    title: 'A ferret changed a rule',
    body: `${who} replaced its rule ${before?.id ?? ''}: ${quote(before?.words ?? '')} is now ${now.id}: ${quote(now.words)}. It waits for your yes, under Rules beside its chat.`,
  };
}
