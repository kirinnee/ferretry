/**
 * ONE QUIET LINE, once on a computer: ferrets now move between its logins by themselves. Every login is allowed for automatic moves until the owner takes
 * it out (docs/auto-moves.md), and a login that must stay apart, for example one of a company, has to be easy to take out BEFORE anything moves: a login
 * nobody answered for may be moved to and from only ONE HOUR AFTER this line stands ({@link movesFrom}). Said when two logins a ferret could really go
 * between are allowed and at least one of them was never set by anybody; a machine whose logins all carry a written answer hears nothing. It names EVERY login
 * nobody answered for: until this was the default, switching a login off left nothing in its file, so one that was switched off then is among them. One that has
 * no other login to swap with yet is named too, apart: the hour is one for all, so when a second one comes nothing says it again.
 */
import { clipAtWord } from '@ferretry/core-asks/contract/v2';
import { zonedWords } from '@ferretry/std';
import {
  type AutoMoveAnswers,
  type LoginFile,
  type LoginView,
  type NoticesState,
  allowsAutoMove,
} from '../../../contract/index.ts';
import { addressOf, credentialOf } from '../shared/credential.ts';
import type { LoginNoticeRow } from './types.ts';
import { type LoginWords, ZONE } from './wording.ts';

/** The name it is remembered by, beside the logins': no login's id has a colon. Its number is the instant the line stood. */
export const MOVES_ALLOWED_MEMORY = 'moves:allowed';
/** The same for the one thing more it can say: `warden.yaml` still holds a "no" to stopping the background jobs that are in the way. */
export const JOBS_HOLD_MEMORY = 'moves:jobs';
/** Remembered once on a computer that had no login at all when this build first looked: nobody was using one, so there is no hour to wait. */
export const MOVES_FRESH_MEMORY = 'moves:fresh';

/** How long the line stands before anything moves because of it. */
export const MOVES_AFTER_MS = 3_600_000;

/** From when a login nobody answered for may be moved to and from; `undefined` while the line does not stand. */
export function movesFrom(state: Pick<NoticesState, 'raised'>): number | undefined {
  if (state.raised[MOVES_FRESH_MEMORY] !== undefined) return 0;
  const said = state.raised[MOVES_ALLOWED_MEMORY];
  return said === undefined ? undefined : said + MOVES_AFTER_MS;
}

/** What was said about each allowed login, from the files that are in effect. */
export function autoMoveAnswers(
  files: ReadonlyMap<string, LoginFile>,
  inEffect: (id: string) => boolean,
  state: Pick<NoticesState, 'raised'>,
): AutoMoveAnswers {
  const from = movesFrom(state);
  const allowed = [...files].filter(([id, file]) => allowsAutoMove(file) && inEffect(id));
  return {
    logins: Object.fromEntries(allowed.map(([id, file]) => [id, file.allowAutoMove === true ? 'yes' : 'unset'])),
    addresses: Object.fromEntries(allowed.map(([id, file]) => [id, addressOf(credentialOf(file))])),
    ...(from === undefined ? {} : { from }),
  };
}

/** A maker of its own: nobody can ever swap with it. */
const ALONE = 'login:';
/** Whose account a sign-in of the tool itself is, by the name a token of the same maker says. */
const OWN_MAKER: Readonly<Record<string, string | undefined>> = { 'claude-code': 'anthropic', codex: 'openai' };

/**
 * Where a login's ferrets can go at all, as one word: the same tool, the same maker and the same address. A key made by hand is a maker of its own, so it
 * has nobody to swap with (the Warden judges it so too, `providerOf`).
 */
export const movePlace = (login: LoginView, address: string): string => {
  const signedInAt = OWN_MAKER[login.harness] ?? login.harness;
  const maker =
    login.provider ??
    (login.store === 'environment' ? (login.environment?.preset?.id ?? `${ALONE}${login.id}`) : signedInAt);
  return [login.harness, maker, address].join(' ');
};

/** The most logins it names, and the most it says of one name. */
const NAMED = 20;
const NAME_LENGTH = 60;

/** The box's own words on the Warden's page. */
const JOBS_HOLD_WAY =
  'To change that, open Settings › Warden and tick "Stop its background jobs if they are in the way".';

type MovesRow = Pick<LoginNoticeRow, 'id' | 'label' | 'place' | 'moves'>;

/** The allowed logins, and whether another one is there that a ferret on this one could really go to. */
function allowedLogins(rows: readonly MovesRow[]) {
  const allowed = rows.filter(row => row.moves !== undefined && row.place !== undefined);
  const swaps = (row: MovesRow): boolean => allowed.some(other => other !== row && other.place === row.place);
  return { allowed, swaps };
}

/**
 * What the line says, or `undefined` where there is nothing to say: no login that nobody answered for has another allowed one to swap with. `from` is when
 * the moves begin; absent on a computer set up fresh, where nothing was switched off before either. `jobsHold` adds that jobs still hold a move.
 */
export function movesAllowedWords(
  rows: readonly MovesRow[],
  from?: number,
  jobsHold = false,
): LoginWords | undefined {
  const { allowed, swaps } = allowedLogins(rows);
  const unanswered = allowed.filter(row => row.moves === 'unset' && row.place?.includes(` ${ALONE}`) !== true);
  const now = unanswered.filter(swaps);
  if (now.length === 0) return undefined;
  const later = unanswered.filter(row => !swaps(row));
  const named = (rows: typeof allowed): readonly string[] => [
    ...rows.slice(0, NAMED).map(row => `- ${clipAtWord(row.label ?? row.id, NAME_LENGTH)}`),
    ...(rows.length > NAMED ? [`- and ${String(rows.length - NAMED)} more`] : []),
  ];
  const when = from === undefined ? 'When' : `From ${zonedWords(from, ZONE)} on, when`;
  return {
    subject: 'Ferrets may now move between your logins',
    why: `Nothing to do. ${when} a login is used up or its sign-in ends, the Warden moves its ferrets to another login of the same tool with room.`,
    context: [
      from === undefined
        ? 'You never set this for these logins, so they are allowed:'
        : 'You never set this for these logins, so they are allowed from then on:',
      ...named(now),
      ...(later.length === 0
        ? []
        : ['The same holds for these, once there is another login for them to swap with:', ...named(later)]),
      ...(from === undefined ? [] : ['If you had switched one off before, switch it off once more.']),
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
  const { allowed, swaps } = allowedLogins(rows);
  if (!allowed.some(swaps)) return undefined;
  return {
    subject: 'Background jobs still hold a move',
    why: 'Nothing to do. The Warden may move a ferret to another login, but not stop its background jobs: your settings say no, so the ferret waits.',
    context: JOBS_HOLD_WAY,
  };
}
