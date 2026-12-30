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
/** The same for the one thing more it can say: `warden.yaml` still holds a "no" to stopping the background jobs that are in the way. */
export const JOBS_HOLD_MEMORY = 'moves:jobs';

/** The most logins it names, and the most it says of one name. */
const NAMED = 20;
const NAME_LENGTH = 60;

/** The box's own words on the Warden's page. */
const JOBS_HOLD_WAY =
  'To change that, open Settings › Warden and tick "Stop its background jobs if they are in the way".';

/**
 * What the line says, or `undefined` where there is nothing to say: no login that nobody answered for has another allowed one of its tool to swap with.
 */
export function movesAllowedWords(
  rows: readonly MovesRow[],
  jobsHold = false,
): LoginWords | undefined {
  const unanswered = swappable(rows).filter(row => row.moves === 'unset');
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
      ...(jobsHold ? [`Background jobs still hold a move on this computer. ${JOBS_HOLD_WAY}`] : []),
    ].join('\n'),
  };
}

/**
 * The same quiet line with the jobs alone: every login was answered for, or the logins were named before. Nothing where no ferret can move
 * by itself: the jobs then hold nothing.
 */
export function jobsHoldWords(rows: readonly MovesRow[]): LoginWords | undefined {
  if (swappable(rows).length === 0) return undefined;
  return {
    subject: 'Background jobs still hold a move',
    why: 'Nothing to do. The Warden may move a ferret to another login, but not stop its background jobs: your settings say no, so the ferret waits.',
    context: JOBS_HOLD_WAY,
  };
}

type MovesRow = Pick<LoginNoticeRow, 'id' | 'label' | 'harness' | 'moves'>;

/** The logins a ferret may leave or reach by itself: each has another allowed one of its tool. */
function swappable(rows: readonly MovesRow[]): readonly MovesRow[] {
  const allowed = rows.filter(row => row.moves !== undefined && row.harness !== undefined);
  return allowed.filter(row => allowed.some(other => other !== row && other.harness === row.harness));
}
