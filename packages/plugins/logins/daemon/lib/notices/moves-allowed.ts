/**
 * ONE QUIET LINE, once on a computer: ferrets now move between its logins by themselves. Every login is allowed for automatic moves until the owner takes
 * it out (docs/auto-moves.md), and a login that must stay apart, for example one of a company, has to be easy to take out. Said when two logins of one
 * tool are allowed and at least one of them was never set by anybody; a machine whose logins all carry a written answer hears nothing.
 */
import type { LoginNoticeRow } from './types.ts';

/** The name it is remembered by, beside the logins': no login's id has a colon. */
export const MOVES_ALLOWED_MEMORY = 'moves:allowed';

export const MOVES_ALLOWED_WORDS = {
  title: 'Ferrets now move between your logins by themselves',
  why: 'When a login reaches its limit or its sign-in ends, the Warden moves its ferrets to another login of the same tool that has room. Before, it asked you first unless you had allowed both logins.',
  howToResolve:
    'Nothing to do if that is fine. To keep a login out, for example one of a company, open it in Settings › Logins and turn off "Allow automatic moves".',
} as const;

/** Whether there is anything to say: two allowed logins of one tool, one of them allowed only because nobody set it. */
export const movesAllowedMatters = (rows: readonly Pick<LoginNoticeRow, 'harness' | 'moves'>[]): boolean => {
  const allowed = rows.filter(row => row.moves !== undefined && row.harness !== undefined);
  return allowed.some(
    row => row.moves === 'unset' && allowed.some(other => other !== row && other.harness === row.harness),
  );
};
