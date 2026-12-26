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

export const closedWord = (ask: {
  readonly state: string;
  readonly type?: string | undefined;
  readonly told?: true | undefined;
  readonly closeReason?: string | undefined;
}): string => {
  // It only told, so there was nothing to acknowledge.
  if (ask.state === 'answered' && ask.told === true) return 'Seen';
  if (ask.state === 'answered') return ask.type === 'notice' ? 'Acknowledged' : 'Answered';
  if (ask.closeReason !== undefined) return BY_REASON[ask.closeReason] ?? 'Closed';
  // Dismissed with no reason read yet (a row, before the full item): plain Closed, true in every case.
  return 'Closed';
};
