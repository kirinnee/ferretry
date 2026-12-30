/**
 * ONE QUIET LINE, once on a computer: ferrets now move between its logins by themselves. Every login is allowed for automatic moves until the owner takes
 * it out (docs/auto-moves.md), and a login that must stay apart, for example one of a company, has to be easy to take out. Said when two logins of one
 * tool are allowed and at least one of them was never set by anybody; a machine whose logins all carry a written answer hears nothing.
 */
import type { LoginNoticeRow } from './types.ts';
import type { LoginWords } from './wording.ts';

/** The name it is remembered by, beside the logins': no login's id has a colon. */
export const MOVES_ALLOWED_MEMORY = 'moves:allowed';

export const MOVES_ALLOWED_WORDS = {
  subject: 'Ferrets may now move between your logins',
  why: 'Nothing to do. When a login is used up or its sign-in ends, the Warden moves its ferrets to another login of the same tool with room.',
  context:
    '- To keep a login out, for example one of a company, open it in Settings › Logins and turn off "Allow automatic moves".\n- Before, the Warden asked you first unless you had allowed both logins.',
} as const satisfies LoginWords;

/** Whether there is anything to say: two allowed logins of one tool, one of them allowed only because nobody set it. */
export const movesAllowedMatters = (rows: readonly Pick<LoginNoticeRow, 'harness' | 'moves'>[]): boolean => {
  const allowed = rows.filter(row => row.moves !== undefined && row.harness !== undefined);
  return allowed.some(
    row => row.moves === 'unset' && allowed.some(other => other !== row && other.harness === row.harness),
  );
};
