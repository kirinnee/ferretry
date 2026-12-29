/**
 * WHICH FIELDS ARE HIDDEN, by what the page itself says they are for. A `secret` (a password, a one-time code) is painted over for everybody, and ends
 * the export of files for the whole browser. A `card` field is hidden from ferrets alone and only while it is filled, as a person pays by hand and has to
 * see what they type, and a receipt has to come. Its `date` is not looked for in other text: a calendar is full of them.
 */
type HiddenKind = 'secret' | 'card' | 'date';

const SECRET = ['current-password', 'new-password', 'one-time-code'];
const CARD = ['cc-number', 'cc-csc'];
const DATE = ['cc-exp'];

export function hiddenKind(
  type: string | null | undefined,
  autocomplete: string | null | undefined,
): HiddenKind | undefined {
  const hints = (autocomplete ?? '').toLowerCase().split(/\s+/u);
  if (type?.toLowerCase() === 'password' || hints.some(hint => SECRET.includes(hint))) return 'secret';
  if (hints.some(hint => CARD.includes(hint))) return 'card';
  return hints.some(hint => DATE.includes(hint)) ? 'date' : undefined;
}

/** The same fields as a search finds them. */
export const HIDDEN_FIELDS = [
  '[type="password" i]',
  ...[...SECRET, ...CARD, ...DATE].map(hint => `[autocomplete~="${hint}" i]`),
].join(', ');
