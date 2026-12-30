/**
 * ONE QUIET LINE, once on a computer: ferrets now move between its logins by themselves. Every login is allowed for automatic moves until the owner takes
 * it out (docs/auto-moves.md), and a login that must stay apart, for example one of a company, has to be easy to take out. Said when two logins of one
 * tool are allowed and at least one of them was never set by anybody; a machine whose logins all carry a written answer hears nothing. It names the logins
 * nobody answered for: until this was the default, switching a login off left nothing in its file, so one that was switched off then is among them.
 */
import { clipAtWord } from '@ferretry/core-asks/contract/v2';
import type { LoginNoticeRow } from './types.ts';
import type { LoginWords } from './wording.ts';

/** The name it is remembered by, beside the logins': no login's id has a colon. */
export const MOVES_ALLOWED_MEMORY = 'moves:allowed';

/** The most logins it names, and the most it says of one name. */
const NAMED = 20;
const NAME_LENGTH = 60;

/**
 * What the line says, or `undefined` where there is nothing to say: no login that nobody answered for has another allowed one of its tool to swap with.
 */
export function movesAllowedWords(
  rows: readonly Pick<LoginNoticeRow, 'id' | 'label' | 'harness' | 'moves'>[],
): LoginWords | undefined {
  const allowed = rows.filter(row => row.moves !== undefined && row.harness !== undefined);
  const unanswered = allowed.filter(
    row => row.moves === 'unset' && allowed.some(other => other !== row && other.harness === row.harness),
  );
  if (unanswered.length === 0) return undefined;
  const names = unanswered.slice(0, NAMED).map(row => `- ${clipAtWord(row.label ?? row.id, NAME_LENGTH)}`);
  const more = unanswered.length - names.length;
  return {
    subject: 'Ferrets may now move between your logins',
    why: 'Nothing to do. When a login is used up or its sign-in ends, the Warden moves its ferrets to another login of the same tool with room.',
    context: [
      'You never set this for these logins, so they are allowed now:',
      ...names,
      ...(more > 0 ? [`- and ${String(more)} more`] : []),
      'If you had switched one off before, switch it off once more.',
      'To keep a login out, for example one of a company, open it in Settings › Logins and turn off "Allow automatic moves".',
    ].join('\n'),
  };
}
