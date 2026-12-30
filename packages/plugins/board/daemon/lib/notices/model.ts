/**
 * THE NOTICES AS A VALUE: what one look at GitHub, one take and the passing of time do to them. Pure, and it answers the same file when nothing changed, so a
 * look that finds what the last one found writes nothing.
 */
import {
  MAX_NOTICE_LINE,
  type NoticeOver,
  type NoticeTaken,
  type PullNotice,
  type PullNoticesFile,
} from '../../../contract/index.ts';
import type { PullHearer, PullLook, PullOf, TrueNow } from '../pulls/types.ts';

/** How many that are over are remembered. */
const OVER_KEPT = 200;

export const NO_NOTICES: PullNoticesFile = { format: 1, next: 1, open: [], over: [], wakes: [] };

type Hearing = Pick<PullNotice, 'pull' | 'task' | 'follower'>;

const hearingOf = ({ pull, hearer }: PullOf): Hearing => ({ pull, ...hearer });
const placeOf = ({ pull, task, follower }: Hearing): string => JSON.stringify([pull, task ?? null, follower ?? null]);
const keyOf = (state: string, of: string): string => JSON.stringify([state, of]);
const hearerOf = ({ task, follower }: PullNotice): PullHearer =>
  task === undefined ? { follower: follower ?? '' } : { task };

/** Every pull request and hearer that has a notice, each once. */
export const heldOf = (file: PullNoticesFile): readonly PullOf[] => [
  ...new Map(
    file.open.map(notice => [placeOf(notice), { pull: notice.pull, url: notice.url, hearer: hearerOf(notice) }]),
  ).values(),
];

/** What the look says of it now: the words, whom it waits for, and whether it is still quiet (one that was told stays told). */
const factsOf = (url: string, seen: TrueNow) => ({
  url,
  line: seen.line.replaceAll(/\s+/gu, ' ').trim().slice(0, MAX_NOTICE_LINE),
  waitsFor: seen.waitsFor,
  ...(seen.since === undefined ? {} : { since: seen.since }),
  ...(seen.once === undefined ? {} : { once: seen.once }),
});

const renewed = (held: PullNotice, url: string, seen: TrueNow): PullNotice => {
  const facts = factsOf(url, seen);
  const isLoud = held.quiet === true && seen.quiet !== true;
  const isSame = Object.entries(facts).every(([name, value]) => held[name as keyof PullNotice] === value);
  if (isSame && !isLoud) return held;
  const { quiet, ...rest } = held;
  return { ...rest, ...facts, ...(quiet === undefined || isLoud ? {} : { quiet }) };
};

/** News is not untrue because nobody looks at its pull request any more: it stands until somebody has read it. */
const staysWhenGone = (notice: PullNotice): boolean =>
  notice.once === true && notice.quiet !== true && notice.taken === undefined;

const ended = (notices: readonly PullNotice[], at: string): readonly NoticeOver[] =>
  notices.map(({ n, pull, state }) => ({ n, pull, state, at }));

/** The file after these notices are over. */
export const withoutThese = (file: PullNoticesFile, over: readonly PullNotice[], at: string): PullNoticesFile =>
  over.length === 0
    ? file
    : {
        ...file,
        open: file.open.filter(each => !over.includes(each)),
        over: [...file.over, ...ended(over, at)].slice(-OVER_KEPT),
      };

/** One pull request for one hearer: new ones open, held ones are renewed, missing ones are over. */
const looked = (file: PullNoticesFile, look: PullLook, at: string): PullNoticesFile => {
  const place = placeOf(hearingOf(look.of));
  const seen = new Map(look.trueNow.map(each => [keyOf(each.state, each.of), each]));
  const held = file.open.filter(each => placeOf(each) === place);
  const gone = held.filter(each => !seen.has(keyOf(each.state, each.of)) && !staysWhenGone(each));
  const kept = withoutThese(file, gone, at);
  let hasChanged = false;
  const open = kept.open.map(each => {
    const now = placeOf(each) === place ? seen.get(keyOf(each.state, each.of)) : undefined;
    const next = now === undefined ? each : renewed(each, look.of.url, now);
    hasChanged ||= next !== each;
    return next;
  });
  const known = new Set(held.map(each => keyOf(each.state, each.of)));
  const fresh = [...seen]
    .filter(([key]) => !known.has(key))
    .map(
      ([, each], index): PullNotice => ({
        n: kept.next + index,
        ...hearingOf(look.of),
        state: each.state,
        of: each.of,
        ...factsOf(look.of.url, each),
        ...(each.quiet === undefined ? {} : { quiet: each.quiet }),
        openedAt: at,
        told: [],
      }),
    );
  if (fresh.length === 0) return hasChanged ? { ...kept, open } : kept;
  return { ...kept, next: kept.next + fresh.length, open: [...open, ...fresh] };
};

export const reconciled = (file: PullNoticesFile, looks: readonly PullLook[], at: string): PullNoticesFile =>
  looks.reduce((now, look) => looked(now, look, at), file);

/** Takes that have run out: the notice is open again and is told afresh. */
export const reopened = (file: PullNoticesFile, nowMs: number): PullNoticesFile => {
  const isOut = ({ taken }: PullNotice): boolean => taken?.until !== undefined && Date.parse(taken.until) <= nowMs;
  if (!file.open.some(isOut)) return file;
  return {
    ...file,
    open: file.open.map(each => {
      if (!isOut(each)) return each;
      const { taken: _out, ...open } = each;
      return { ...open, told: [] };
    }),
  };
};

const DAY_MS = 24 * 60 * 60_000;

/** Marks these as taken. News that is taken is taken for good; what only the owner can end is asked about again after a day, not after an hour. */
export const taken = (
  file: PullNoticesFile,
  numbers: ReadonlySet<number>,
  take: NoticeTaken & { readonly until: string },
): PullNoticesFile => ({
  ...file,
  open: file.open.map(each => {
    if (!numbers.has(each.n)) return each;
    const { until, ...forGood } = take;
    if (each.once === true) return { ...each, taken: forGood };
    const isOwners = each.waitsFor === 'owner' && take.why === undefined;
    return {
      ...each,
      taken: { ...forGood, until: isOwners ? new Date(Date.parse(take.at) + DAY_MS).toISOString() : until },
    };
  }),
});

/** Nobody has it: it is to be told, and told again. */
export const isWaiting = (notice: PullNotice): boolean => notice.taken === undefined && notice.quiet !== true;
