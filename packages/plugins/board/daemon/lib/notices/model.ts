/**
 * THE NOTICES AS A VALUE: what one look at GitHub, one take and the passing of time do to them. Pure, and it answers the same file when nothing changed, so a
 * look that finds what the last one found writes nothing.
 */
import {
  MAX_NOTICE_LINE,
  NOTICE_TAKE_HOURS,
  type NoticeOver,
  type NoticeTaken,
  type PullNotice,
  type PullNoticesFile,
} from '../../../contract/index.ts';
import type { HeldPull, PullHearer, PullLook, PullOf, TrueNow } from '../pulls/types.ts';

/** How many that are over are remembered. */
const OVER_KEPT = 200;

export const NO_NOTICES: PullNoticesFile = { format: 1, next: 1, open: [], over: [], wakes: [] };

type Hearing = Pick<PullNotice, 'pull' | 'task' | 'follower'>;

const hearingOf = ({ pull, hearer }: PullOf): Hearing => ({ pull, ...hearer });
const placeOf = ({ pull, task, follower }: Hearing): string => JSON.stringify([pull, task ?? null, follower ?? null]);
const keyOf = (state: string, of: string): string => JSON.stringify([state, of]);
const hearerOf = ({ task, follower }: PullNotice): PullHearer =>
  task === undefined ? { follower: follower ?? '' } : { task };

/** Every pull request and hearer that has a notice, each once, with what is held of it. */
export const heldOf = (file: PullNoticesFile): readonly HeldPull[] => {
  const held = new Map<string, { readonly of: PullOf; readonly states: HeldPull['states'][number][] }>();
  for (const notice of file.open) {
    const { pull, url, state, of, once, taken, wasTaken } = notice;
    const each = held.get(placeOf(notice)) ?? { of: { pull, url, hearer: hearerOf(notice) }, states: [] };
    each.states.push({
      ...{ state, of, taken: taken !== undefined },
      ...(once === undefined ? {} : { once }),
      ...(taken === undefined ? {} : { takenAt: taken.at }),
      ...(taken?.why === undefined ? {} : { onPurpose: true }),
      ...(wasTaken === undefined ? {} : { wasTaken }),
    });
    held.set(placeOf(notice), each);
  }
  return [...held.values()];
};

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

/** The file after these notices are over. */
const withoutThese = (file: PullNoticesFile, over: readonly PullNotice[], at: string): PullNoticesFile => {
  if (over.length === 0) return file;
  const ended = over.map(({ n, pull, state }): NoticeOver => ({ n, pull, state, at }));
  return {
    ...file,
    open: file.open.filter(each => !over.includes(each)),
    over: [...file.over, ...ended].slice(-OVER_KEPT),
  };
};

/** One pull request for one hearer: new ones open, held ones are renewed, missing ones are over. */
const looked = (file: PullNoticesFile, look: PullLook, at: string): PullNoticesFile => {
  const place = placeOf(hearingOf(look.of));
  const seen = new Map(look.trueNow.map(each => [keyOf(each.state, each.of), each]));
  const held = file.open.filter(each => placeOf(each) === place);
  const gone = held.filter(each => !seen.has(keyOf(each.state, each.of)));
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

/** What the same ferret took a moment later comes back with the first of them: one message, not one for each. */
const TOGETHER_MS = 5 * 60_000;

/** Takes that have run out: the notice is open again and is told afresh. */
export const reopened = (file: PullNoticesFile, nowMs: number): PullNoticesFile => {
  const isOut = ({ taken: now }: PullNotice, early = 0): boolean =>
    now?.until !== undefined && Date.parse(now.until) - early <= nowMs;
  const back = new Set(file.open.filter(each => isOut(each)).map(each => each.taken?.by));
  if (back.size === 0) return file;
  const isBack = (each: PullNotice): boolean =>
    isOut(each) || (each.taken?.why === undefined && back.has(each.taken?.by) && isOut(each, TOGETHER_MS));
  return {
    ...file,
    open: file.open.map(each => {
      if (!isBack(each)) return each;
      const { taken: _out, ...open } = each;
      return { ...open, told: [], wasTaken: true as const };
    }),
  };
};

const HOUR_MS = 60 * 60_000;

/** One take. A wait on purpose has the end it was given; an "I have it" lasts longer each time; news is taken for good. */
const takenBy = (notice: PullNotice, take: NoticeTaken): PullNotice => {
  if (notice.once === true) return { ...notice, taken: { by: take.by, at: take.at } };
  if (take.until !== undefined) return { ...notice, taken: take };
  // Said twice in a row it is one take.
  const isAnew = notice.taken === undefined || notice.taken.why !== undefined;
  const takes = [...(notice.takes ?? []), ...(isAnew ? [take.at] : [])].slice(0, NOTICE_TAKE_HOURS.length);
  const hours = NOTICE_TAKE_HOURS[Math.max(takes.length, 1) - 1] ?? 1;
  return { ...notice, takes, taken: { ...take, until: new Date(Date.parse(take.at) + hours * HOUR_MS).toISOString() } };
};

/** From this take on the owner reads that it is still so. */
const TOLD_AT_TAKE = 4;

/** Since when the owner should know that its ferret takes it again and again; `undefined`: not yet, or it is waited with on purpose. */
export const takenAgainSince = ({ takes, taken: now, waitsFor }: PullNotice): string | undefined =>
  waitsFor === 'lead' && now?.why === undefined ? takes?.[TOLD_AT_TAKE - 1] : undefined;

/** Marks these as taken. */
export const taken = (file: PullNoticesFile, numbers: ReadonlySet<number>, take: NoticeTaken): PullNoticesFile => ({
  ...file,
  open: file.open.map(each => (numbers.has(each.n) ? takenBy(each, take) : each)),
});

/** Nobody has it: it is to be told, and told again. */
export const isWaiting = (notice: PullNotice): boolean =>
  notice.taken === undefined && notice.quiet !== true && notice.waitsFor === 'lead';

/** Only the owner can end it: it stands on an item and wakes nobody. */
export const isOwners = (notice: PullNotice): boolean => notice.waitsFor === 'owner' && notice.quiet !== true;
