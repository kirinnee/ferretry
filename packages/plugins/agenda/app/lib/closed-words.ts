/**
 * HOW A CLOSED ASK IS WORDED, in ONE place (the ask's page, the Log): by the reason its writer closed it with. "Dismissed" is only the
 * owner's own clear; a writer's yes reads "Approved", its no "Refused"; anything else a writer closed reads "Closed".
 */

const BY_REASON: Readonly<Record<string, string>> = {
  approved: 'Approved',
  refused: 'Refused',
  'changes-asked': 'Changes asked',
  'not-now': 'Not now',
  dismissed: 'Dismissed',
};

/**
 * The line an open page draws for an item that closed. The sentence its closer wrote stands only for an item that GAVE WAY to a new one
 * (`superseded`: only the program says that, so the words are Ferretry's own); for every other closed item the word is the program's
 * ("Approved", "Dismissed", "Closed"), because a ferret that takes back its own item writes a reason of its own and the page must not
 * read it as the program's word.
 */
export const closedLine = (
  ask: Parameters<typeof closedWord>[0] & { readonly closeNote?: string | undefined },
): string =>
  ask.closeReason === 'superseded' && ask.closeNote !== undefined && ask.closeNote.trim() !== ''
    ? ask.closeNote.trim()
    : closedWord(ask);

export const closedWord = (ask: {
  readonly state: string;
  readonly type?: string | undefined;
  readonly told?: true | undefined;
  readonly closeReason?: string | undefined;
}): string => {
  // It only told, so there was nothing to acknowledge.
  if (ask.state === 'answered' && ask.told === true) return 'Seen';
  if (ask.state === 'answered') return ask.type === 'notice' ? 'Acknowledged' : 'Answered';
  // The value it asked for was given: nothing was allowed by it.
  if (ask.type === 'input' && ask.closeReason === 'approved') return 'Answered';
  if (ask.closeReason !== undefined) return BY_REASON[ask.closeReason] ?? 'Closed';
  // Dismissed with no reason read yet (a row, before the full item): plain Closed, true in every case.
  return 'Closed';
};
