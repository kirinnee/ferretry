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

/** What the ferret is told when the owner changes a rule's words. */
export const changedByOwnerText = (old: Pick<Rule, 'id' | 'words'>, fresh: Pick<Rule, 'id' | 'words'>): string =>
  `The owner changed your rule ${old.id}: ${quote(old.words)} is now ${fresh.id}: ${quote(fresh.words)}.`;

/** The quiet notice for the owner when a ferret writes down, replaces or drops a rule. */
export function ferretChangedNotice(
  ferret: string,
  change: 'added' | 'replaced' | 'dropped',
  now: Pick<Rule, 'id' | 'words' | 'source'>,
  before?: Pick<Rule, 'id' | 'words'>,
): { readonly title: string; readonly body: string } {
  // The reference form (`:<ferret>`) is read by the app as that ferret's callsign and title, as every other notice names one.
  const who = `:${ferret}`;
  if (change === 'added')
    return {
      title: 'A ferret wrote down a rule',
      body: `${who} wrote down ${now.id} as a rule that holds from now on: ${quote(now.words)}. Remove it on the ferret's page if it is not what you said.`,
    };
  if (change === 'dropped')
    return {
      title: 'A ferret dropped a rule',
      // A rule that stood in the owner's own words is said to have: dropping it is not the same as dropping a note.
      body: `${who} dropped its rule ${now.id}${now.source === 'owner-message' ? ', which stood in your own words' : ''}: ${quote(now.words)}.`,
    };
  return {
    title: 'A ferret changed a rule',
    body: `${who} replaced its rule ${before?.id ?? ''}: ${quote(before?.words ?? '')} is now ${now.id}: ${quote(now.words)}.`,
  };
}
