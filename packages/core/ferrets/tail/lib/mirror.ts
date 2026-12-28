/**
 * THE DAEMON'S MIRROR of the Tail hosts' logs (FT-7b "Tail Sync"). The log lives in the Tail host's own store, on its own
 * machine; the daemon keeps only a window per ferret, filled over the link, and serves the TailFeed from it.
 *
 * CATCH-UP IS BY VERSION, FROM THE LOG. A ferret's window is brought up to the head the host reports by paging `tails.read`
 * from the version the window already holds, however many pages that takes (a page may be short: the host's answer is size
 * bound, so a short page is not the end), and it is never called caught up while the head is short of what the host said. Every
 * record is pushed through the window, so a reader hears each one once, in order, whether it was written while the link was
 * up or during a 30 s drop (H17). Only a ferret the mirror holds nothing of, a new epoch, or rows the host's retention swept
 * start the window over, and the reader is told with a `reset`.
 *
 * ONE LIVE STREAM tells the mirror what the host commits as it happens. It is a doorbell with the record in it: a record that
 * is next in line is pushed at once; anything else (a gap, a ferret not yet caught up, the host's `lost` marker, a stream that
 * ended) asks for a catch-up from the log instead. So a missed item can delay a record, never lose it.
 *
 * BOUNDED. The host answers a caller 16 requests at a time, so the mirror keeps its own calls to {@link RPC_PARALLEL} and tries
 * again, with a growing pause, those the host answered `busy`, timed out or refused for a reason that may pass. A ferret that
 * could not be caught up makes `link` say `false` (it never reports a whole link while a tail is not), and is tried again in
 * the background until it is.
 *
 * NOTHING IS GIVEN UP ON WHILE THE LINK LIVES. A resume the host did not answer, a ferret whose log it could not read, an attach it
 * did not take and a catch-up that failed each leave ONE pending try, after a pause that doubles from {@link CATCH_UP_RETRY_MS}
 * to a cap, so nothing busy-loops and nothing waits for ever; an unlink, a detach or a new link cancels it. A failed read is never
 * an empty log: only a head with no rows is complete without reading. Every await re-checks that its link is still the link and
 * its entry still the ferret's entry, a snapshot of the host never takes a register back to an older version and never brings back
 * a ferret the daemon detached.
 *
 * The mirror is memory only on purpose: a daemon that restarts has nothing to lose, and its first resume rebuilds every window
 * from the host's log.
 */
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import type { BusError, BusPeer, BusRequestId, BusResult } from '@ferretry/kernel/contract/bus';
import { milliseconds } from '@ferretry/std';
import type {
  FerretTailView,
  RegisterSnapshot,
  TailFeed,
  TailAfterView,
  TailAroundPlace,
  TailAroundView,
  TailBefore,
  TailOlderResult,
  TailPageView,
  TailRecord,
  TailRecordView,
  TailSearchQuery,
  TailSearchView,
  Versioned,
} from '../../contract/index.ts';
import { parseSavedRegisters } from '../../daemon/lib/tail/registers.ts';
import {
  DetachReplySchema,
  FenceReplySchema,
  type HeadWire,
  LIVE_TOPIC,
  LiveSchema,
  type TailsApi,
  WireRecordSchema,
  fromWire,
} from './api.ts';
import { createTailFeed } from './feed.ts';
import { olderFailure, olderOf } from './older.ts';
import type { FenceAnswer } from './process-spans.ts';
import { type TailWindow, type WindowLimits, WINDOW_LIMITS, createTailWindow } from './window.ts';
import { z } from 'zod';

/** How long a stream the host ended on a live link waits before it is followed again. */
export const REFOLLOW_MS = 1_000;
/** How many of the mirror's requests are out at once: the host answers one caller 16 at a time, and attach/detach need room. */
export const RPC_PARALLEL = 8;
/** How many times a request that may succeed later is sent, and the first pause between them (it doubles, up to 4 s). */
export const RPC_TRIES = 5;
/** A fence reads a whole transcript to its end: the host's own bound on that (30 s without progress) plus the bus. */
export const FENCE_DEADLINE_MS = 40_000;
/** Pages per final catch-up pass: a longer burst continues on the next bounded retry. */
export const LAST_WORDS_PAGES = 8;
export const RPC_PAUSE_MS = 100;
/** How long a ferret that could not be caught up waits before its first retry; the pause doubles up to the cap below. */
export const CATCH_UP_RETRY_MS = 1_000;
/** The longest pause between tries of one kind of recovery: they never stop while the link lives, and never come faster. */
const RETRY_CAP_MS = 30_000;
/** A resume names every tail, and the host reads each one's head: far more than the bus's 2 s default. */
const RESUME_DEADLINE_MS = 15_000;
/** How long a read of old rows waits for the host: past it the person is told, once, and may ask again. Never retried here. */
export const OLDER_DEADLINE_MS = 5_000;
/**
 * How many reads of old rows are out at once. They have their OWN places, apart from {@link RPC_PARALLEL}: a live Tail call (attach,
 * detach, a catch-up) is never queued behind a read of old rows, and 4 + 8 stays under the 16 the host answers one caller at a time.
 */
export const OLDER_PARALLEL = 4;
/** How many reads of old rows may wait for one of those places; the next one is told the host is busy at once. */
export const OLDER_QUEUE = 8;

export interface TailMirrorDeps {
  /** A request id nobody has used on this bus: every call here is `none`, and a repeated id would be answered from memory. */
  readonly newId: () => BusRequestId;
  readonly clock: Pick<Clock, 'after' | 'nowMs'>;
  readonly window?: WindowLimits;
  /** Whether a ferret's log is on this machine's host (default: yes). A ferret placed on a linked machine keeps its log there. */
  readonly onThisMachine?: (ferret: string) => boolean;
  /** A ferret's registers changed (or were first learned on a return). */
  readonly onRegisters?: (ferret: string, registers: RegisterSnapshot) => void;
  /** A ferret's window holds what its log held when the host was asked (an empty log included). Said at every catch-up. */
  readonly onCaughtUp?: (ferret: string) => void;
  /**
   * The file was read through its final EOF and the followed log answered empty. `source` is that file's PROVED identity: the 16 hex its
   * rows carry as `source.identity`, named by the host that read it. Never the path (the daemon keeps that private); a file whose source
   * the reader could not prove announces nothing. The consumer also proves process exit.
   */
  readonly onDrained?: (ferret: string, source: string) => void;
}

export interface TailMirror {
  readonly feed: TailFeed;
  /** One ferret's window as a view that answers at once, or `undefined` when this mirror holds no tail for it. */
  view(ferret: string): FerretTailView | undefined;
  /**
   * A link is up: follow the host's live stream, ask what it holds and bring every ferret up to it from the log. `true` only
   * when every tail is caught up; `false` when the host did not answer or a tail could not be caught up (it is tried again
   * until it is, as long as the link lives).
   */
  link(peer: BusPeer<TailsApi>): Promise<boolean>;
  /** The link is down. What was mirrored stays readable. */
  unlink(): void;
  /**
   * Ask the host to read the ferret's transcript to its current end and answer the log head (a FENCE: what is at or below it was written
   * before the ask, what comes after was written after). `undefined`: not asked, refused or not answered (no link, a ferret placed on
   * another machine, a read that was not complete): a fence that did not happen proves nothing. Asked once, never retried.
   */
  fence(ferret: string): Promise<FenceAnswer | undefined>;
  /** Tell the host to tail a ferret's transcript, now and after every return of its link. */
  attach(
    ferret: string,
    harness: string,
    file: string,
    more?: {
      readonly format?: string | undefined;
      readonly session?: string | undefined;
      readonly unsettled?: true;
    },
  ): Promise<HeadWire | null | undefined>;
  detach(ferret: string): Promise<void>;
  registers(ferret: string): RegisterSnapshot | undefined;
  /**
   * The newest `max` records before a version (`undefined`: the newest), oldest first, from the host's LOG: it needs no tail, so
   * a ferret that ended answers like a live one. One request with a deadline, never retried: a host that is down, busy or whose log
   * would not answer comes back as a failure with a sentence, never as an empty page.
   */
  page(ferret: string, before: TailBefore | undefined, max: number): Promise<TailOlderResult<TailPageView>>;
  /** The next `max` records after a version or a record id, oldest first, under the same rules as {@link TailMirror.page}. */
  after(ferret: string, after: TailBefore, max: number): Promise<TailOlderResult<TailAfterView>>;
  /** The rows around the line that starts at `offset` of file `identity`, or around one record by its id; a place the log does not hold is `unknown-place`, an id it does not hold `unknown-row`. */
  around(
    ferret: string,
    place: TailAroundPlace,
    before: number,
    after: number,
  ): Promise<TailOlderResult<TailAroundView>>;
  /** One bounded look through the host's log for rows that may hold the words, newest first, under the same rules as {@link TailMirror.page}. */
  search(ferret: string, query: TailSearchQuery): Promise<TailOlderResult<TailSearchView>>;
  /** One record whole by id, from the host's log, under the same rules as {@link TailMirror.page}. */
  record(ferret: string, recordId: string): Promise<TailOlderResult<TailRecordView>>;
  linked(): boolean;
  /** Retained state counts for lifecycle diagnostics; no transcript content. */
  retained(): { following: number; detached: number; parked: number; lanes: number };
}

/** One link, by identity: a link that is replaced is another object even when the same peer is given again. */
interface Link {
  readonly peer: BusPeer<TailsApi>;
}

/** A ferret the daemon let go: see `gone`. */
interface Gone {
  sealed?: number;
  told: boolean;
  head?: HeadWire | null;
  unread?: true;
  /** The proved source of the file the host read to its end (its detach answer). */
  source?: string;
  readonly window: TailWindow;
  readonly file?: string;
  drained?: boolean;
  notified?: boolean;
  retry?: Cancel;
  running?: Promise<void>;
  failures: number;
}

type Attachment = {
  readonly harness: string;
  readonly file: string;
  readonly format?: string;
  readonly session?: string;
  /** The file left behind was not said to be written to its end in time: the host says what may be missing. */
  readonly unsettled?: true;
};

interface Followed {
  readonly window: TailWindow;
  attach?: Attachment;
  acknowledged?: Attachment;
  /** The link on which the host said it tails this ferret (an attach it answered, or its resume named it). */
  confirmed?: Link;
  registers?: RegisterSnapshot;
  /** The newest head the host named for this ferret. The window is caught up when it holds it. */
  want?: HeadWire;
  /** The catch-up in progress, if any: callers that arrive while it runs ask for more and share its answer. */
  running?: Promise<boolean>;
  /** The one try that is waiting its turn: attach again, or read again. Never more than one, and always with a pause. */
  retry?: Cancel;
  /** How many tries in a row have failed: the pause before the next one grows with it, up to {@link RETRY_CAP_MS}. */
  failures: number;
}

const EventShape = z.object({ ferretId: z.string(), registers: z.string() });
const ReadShape = z.object({ records: z.array(WireRecordSchema), gapBefore: z.boolean() });
const HeadShape = z.object({ epoch: z.number().int().nonnegative(), seq: z.number().int().nonnegative() });
const PageShape = z.object({
  records: z.array(WireRecordSchema),
  below: z.enum(['more', 'start', 'gone']),
  head: HeadShape.nullable(),
});
const AfterShape = z.object({
  records: z.array(WireRecordSchema),
  above: z.enum(['more', 'head']),
  head: HeadShape.nullable(),
});
const AroundShape = z.object({
  records: z.array(WireRecordSchema),
  hit: z.string().nullable(),
  below: z.enum(['more', 'start', 'gone']),
  above: z.enum(['more', 'head']),
  head: HeadShape.nullable(),
});
const SearchShape = z.object({
  records: z.array(WireRecordSchema),
  more: HeadShape.nullable(),
  scanned: z.number().int().nonnegative(),
});
const RecordShape = z.object({ record: WireRecordSchema.nullable() });

const newer = (a: HeadWire, b: HeadWire | undefined): boolean =>
  b === undefined || a.epoch > b.epoch || (a.epoch === b.epoch && a.seq > b.seq);
/** Whether the window already holds what `want` names (or something newer). */
const holds = (held: HeadWire | undefined, want: HeadWire): boolean => held !== undefined && !newer(want, held);

/** The pause before try number `failures`: it doubles from {@link CATCH_UP_RETRY_MS} and stops growing at {@link RETRY_CAP_MS}. */
const backoff = (failures: number): number =>
  Math.min(RETRY_CAP_MS, CATCH_UP_RETRY_MS * 2 ** Math.min(failures - 1, 10));

/** An answer that may come out differently later (a full queue, a slow disk), as against one that never will. */
const mayPass = (error: BusError): boolean =>
  error.code === 'busy' || error.code === 'timeout' || error.code === 'failed' || error.code === 'refused';

const olderBusy: BusResult<never> = {
  ok: false,
  error: { code: 'busy', sentence: 'The host was not able to take this read of old rows in time.' },
};
const closedAnswer: BusResult<never> = {
  ok: false,
  error: { code: 'closed', sentence: 'The process ended before it answered; send the same request again.' },
};

const REGISTER_NAMES = ['turn', 'partial', 'approvals', 'usage'] as const;

/** The start (boot) a snapshot is of: the one that wrote any of its registers. */
const bootOf = (snapshot: RegisterSnapshot): string | undefined =>
  REGISTER_NAMES.map(name => (snapshot[name] as Versioned<unknown> | undefined)?.version.boot).find(
    boot => boot !== undefined,
  );

/**
 * What a ferret's registers are after `incoming` is heard. `host` is the start the host named in this link's resume, and is
 * unknown until that answers: an update then speaks for itself, because it can only come from the process on this link.
 *
 *   - A register never goes back to an older version of the start it is from.
 *   - A snapshot (`authoritative`) is the host's whole answer, and so is an update that carries a register of the current start
 *     (the host sends its whole saved snapshot every time): a register of another start that it does not have is over (a
 *     half-written `partial` never carries over a restart) and is dropped.
 *   - An update of a start other than the current one is an old word and is ignored; a snapshot's register of another start
 *     is taken whole.
 */
function mergeRegisters(
  held: RegisterSnapshot | undefined,
  incoming: RegisterSnapshot,
  host: string | undefined,
  authoritative: boolean,
): RegisterSnapshot {
  const boot = host ?? bootOf(incoming);
  const whole =
    authoritative ||
    (boot !== undefined &&
      REGISTER_NAMES.some(name => (incoming[name] as Versioned<unknown> | undefined)?.version.boot === boot));
  const merged: Record<string, unknown> = {};
  for (const name of REGISTER_NAMES) {
    const had = held?.[name] as Versioned<unknown> | undefined;
    const heard = incoming[name] as Versioned<unknown> | undefined;
    let kept = had;
    if (heard === undefined) {
      if (whole && had !== undefined && had.version.boot !== boot) kept = undefined;
    } else if (authoritative || heard.version.boot === boot) {
      if (had === undefined || heard.version.boot !== had.version.boot) kept = heard;
      else if (heard.version.n > had.version.n) kept = heard;
    }
    if (kept !== undefined) merged[name] = kept;
  }
  return merged as RegisterSnapshot;
}

export function createTailMirror(deps: TailMirrorDeps): TailMirror {
  const limits = deps.window ?? WINDOW_LIMITS;
  const ferrets = new Map<string, Followed>();
  /** A detach owns the host's stop acknowledgement and its parked reader's final catch-up. Link changes cancel tries,
   * never the duty; retirement also fences every older resume snapshot. */
  const gone = new Map<string, Gone>();
  /** Only snapshots still in flight can name a successfully detached ferret. */
  const snapshots = new Set<number>();
  const quietGone = (token: Gone): void => {
    token.retry?.();
    token.retry = undefined;
  };
  const finished = (token: Gone): boolean => token.told && (token.drained === true || !token.window.followed());
  const retireGone = (): void => {
    for (const [ferret, token] of gone) {
      if (!finished(token)) continue;
      quietGone(token);
      const sealed = token.sealed;
      if (sealed !== undefined && ![...snapshots].some(asked => asked <= sealed)) {
        gone.delete(ferret);
      }
    }
  };
  /** Requests about one ferret's attachment, one at a time in the order they were made (an attach and a detach never cross). */
  const lanes = new Map<string, Promise<unknown>>();
  let current: Link | undefined;
  let stops: Cancel[] = [];
  let live: Cancel | undefined;
  let reopen: Cancel | undefined;
  let resyncing: Promise<boolean> | undefined;
  let resyncAgain = false;
  let resumeRetry: Cancel | undefined;
  let resumeFailures = 0;
  /** The boot the host named in its newest answer. */
  let hostBoot: string | undefined;
  let tick = 0;
  let free = RPC_PARALLEL;
  const waiting: (() => void)[] = [];
  let olderFree = OLDER_PARALLEL;
  const olderWaiting: (() => void)[] = [];

  /**
   * Windows of ferrets the daemon detached that somebody still follows (an open chat, a sync): kept so the follower is neither
   * left without a word nor lost to a revive, which goes on with the SAME window. The last follower leaving drops it, so memory
   * is bounded by what is followed.
   */
  const parked = new Map<string, { readonly window: TailWindow; readonly release: Cancel }>();
  const windowOf = (ferret: string): TailWindow | undefined =>
    ferrets.get(ferret)?.window ?? parked.get(ferret)?.window;

  const entryOf = (ferret: string): Followed => {
    const held = ferrets.get(ferret);
    if (held !== undefined) return held;
    const kept = parked.get(ferret);
    kept?.release();
    parked.delete(ferret);
    const entry: Followed = { window: kept?.window ?? createTailWindow(deps.window), failures: 0 };
    ferrets.set(ferret, entry);
    return entry;
  };

  /** Whether `link` is still the link, and (when named) `entry` still the one held for `ferret`: the check after every await. */
  const alive = (link: Link, ferret?: string, entry?: Followed): boolean =>
    current === link && (ferret === undefined || ferrets.get(ferret) === entry);

  const learn = (ferret: string, entry: Followed, saved: string, authoritative: boolean): void => {
    if (ferrets.get(ferret) !== entry) return;
    const held = entry.registers;
    const next = mergeRegisters(held, parseSavedRegisters(saved), hostBoot, authoritative);
    if (held !== undefined && JSON.stringify(held) === JSON.stringify(next)) return;
    entry.registers = next;
    deps.onRegisters?.(ferret, next);
  };

  const quiet = (entry: Followed): void => {
    entry.retry?.();
    entry.retry = undefined;
  };

  const pause = (ms: number): Promise<void> => new Promise(resolve => void deps.clock.after(milliseconds(ms), resolve));

  const slot = async (): Promise<void> => {
    if (free > 0) {
      free -= 1;
      return;
    }
    await new Promise<void>(resolve => waiting.push(resolve));
  };
  const release = (): void => {
    const next = waiting.shift();
    if (next === undefined) free += 1;
    else next();
  };

  /** One request, at most {@link RPC_PARALLEL} at a time, again after a pause while the answer may still change. */
  const rpc = async <K extends keyof TailsApi['methods'] & string>(
    link: Link,
    method: K,
    body: TailsApi['methods'][K]['request'],
    deadlineMs?: number,
    wanted: () => boolean = () => true,
    tries: number = RPC_TRIES,
  ): Promise<BusResult<TailsApi['methods'][K]['response']>> => {
    let answer: BusResult<TailsApi['methods'][K]['response']> = closedAnswer;
    for (let attempt = 0; attempt < tries; attempt += 1) {
      if (current !== link || !wanted()) return closedAnswer;
      await slot();
      // The wait for a free place can be long: the link may be another one by now, or the request no longer wanted.
      if (current !== link || !wanted()) {
        release();
        return closedAnswer;
      }
      try {
        answer = await link.peer.call(
          deps.newId(),
          method,
          body,
          (deadlineMs === undefined ? undefined : { deadlineMs }) as never,
        );
      } finally {
        release();
      }
      if (answer.ok || !mayPass(answer.error)) return answer;
      if (attempt < tries - 1) await pause(Math.min(4_000, RPC_PAUSE_MS * 2 ** attempt));
    }
    return answer;
  };

  const olderRelease = (): void => {
    const next = olderWaiting.shift();
    if (next === undefined) olderFree += 1;
    else next();
  };

  /**
   * One read of old rows, never retried. It is admitted on its own places ({@link OLDER_PARALLEL}, a queue of {@link OLDER_QUEUE}),
   * and the whole of it (the wait for a place AND the host's answer) is inside ONE {@link OLDER_DEADLINE_MS}: a read admitted late
   * asks the host only for what is left, and one that is not answered in time is `busy`, whatever it was waiting for.
   */
  const olderRpc = async <K extends keyof TailsApi['methods'] & string>(
    link: Link,
    method: K,
    body: TailsApi['methods'][K]['request'],
  ): Promise<BusResult<TailsApi['methods'][K]['response']>> => {
    if (current !== link) return closedAnswer;
    const started = deps.clock.nowMs();
    let expire: (() => void) | undefined;
    const expired = new Promise<'expired'>(resolve => {
      expire = () => resolve('expired');
    });
    const timer = deps.clock.after(milliseconds(OLDER_DEADLINE_MS), () => expire?.());
    let admitted = false;
    let place: (() => void) | undefined;
    try {
      if (olderFree > 0) {
        olderFree -= 1;
        admitted = true;
      } else if (olderWaiting.length >= OLDER_QUEUE) {
        return olderBusy;
      } else {
        const turn = new Promise<'admitted'>(resolve => {
          place = () => resolve('admitted');
          olderWaiting.push(place);
        });
        const first = await Promise.race([turn, expired]);
        if (first === 'expired') {
          const index = olderWaiting.indexOf(place as () => void);
          // Not admitted: leave the queue. A place handed over in the same turn is ours: `admitted` passes it on, never lost.
          if (index >= 0) olderWaiting.splice(index, 1);
          admitted = index < 0;
          return olderBusy;
        }
        admitted = true;
      }
      if (current !== link) return closedAnswer;
      // A place handed over at the very expiry (before the timeout callback ran) finds no budget left: busy, and `admitted` frees the place.
      const left = OLDER_DEADLINE_MS - (deps.clock.nowMs() - started);
      if (left <= 0) return olderBusy;

      const call = link.peer.call(deps.newId(), method, body, { deadlineMs: left } as never);
      const settled = call.finally(olderRelease);
      admitted = false;
      const answer = await Promise.race([settled, expired]);
      return answer === 'expired' ? olderBusy : answer;
    } finally {
      timer();
      if (admitted) olderRelease();
    }
  };

  /** Runs `work` after every earlier request about `ferret` has finished. */
  const serial = <T>(ferret: string, work: () => Promise<T>): Promise<T> => {
    const mine = (lanes.get(ferret) ?? Promise.resolve()).then(work);
    const end = mine.then(
      () => undefined,
      () => undefined,
    );
    lanes.set(ferret, end);
    void end.then(() => {
      if (lanes.get(ferret) === end) lanes.delete(ferret);
    });
    return mine;
  };

  /**
   * Whether the window holds what `want` names. A head with no rows (a checkpoint and nothing else) is held by any window: there
   * is nothing to read, and a window of an OLDER epoch is over, so it starts again empty and its readers are told.
   */
  const reached = (entry: Followed, want: HeadWire): boolean => {
    const held = entry.window.head();
    if (want.seq > 0) return holds(held, want);
    if (held !== undefined && want.epoch > held.epoch) entry.window.reset([]);
    return true;
  };

  const retryDetach = (link: Link, ferret: string, token: Gone): void => {
    if (current !== link || gone.get(ferret) !== token) return;
    quietGone(token);
    token.failures += 1;
    token.retry = deps.clock.after(milliseconds(backoff(token.failures)), () => {
      token.retry = undefined;
      void sendDetach(link, ferret, token);
    });
  };

  /** The detach owns its parked reader's final catch-up, including after a lost answer or a reconnect. */
  const sendDetach = (link: Link, ferret: string, token: Gone): Promise<void> => {
    if (token.running !== undefined) return token.running;
    quietGone(token);
    const wanted = (): boolean => current === link && gone.get(ferret) === token;
    const mine = serial(ferret, async () => {
      if (!wanted()) return;
      const answer = await rpc(link, 'tails.detach', { ferretId: ferret }, undefined, wanted);
      if (!wanted()) return;
      const parsed = answer.ok ? DetachReplySchema.safeParse(answer.value) : undefined;
      token.told = parsed?.success === true;
      if (parsed?.success) {
        token.head = parsed.data.head;
        token.unread = parsed.data.unread;
        token.source = parsed.data.source;
      }
      token.sealed = ++tick;
      if (token.told && token.window.followed()) token.drained = await lastWords(link, ferret, token);
      if (!wanted()) return;
      if (
        token.told &&
        token.drained === true &&
        token.unread !== true &&
        token.file !== undefined &&
        token.source !== undefined &&
        token.window.followed() &&
        !token.notified
      ) {
        token.notified = true;
        deps.onDrained?.(ferret, token.source);
      }
      if (finished(token)) {
        token.failures = 0;
        quietGone(token);
        retireGone();
      } else retryDetach(link, ferret, token);
    }).finally(() => {
      if (token.running === mine) token.running = undefined;
    });
    token.running = mine;
    return mine;
  };

  /** A bounded pass. Only an actual empty read at or beyond the final durable head proves the drain. */
  const lastWords = async (link: Link, ferret: string, token: Gone): Promise<boolean> => {
    const { window, head } = token;
    if (head === undefined) return false;
    const wanted = (): boolean => current === link && gone.get(ferret) === token && window.followed();
    for (let page = 0; page < LAST_WORDS_PAGES; page += 1) {
      if (!wanted()) return false;
      const held = window.head();
      const from =
        head !== null && held?.epoch !== head.epoch
          ? { epoch: head.epoch, seq: 0 }
          : (held ?? { epoch: head?.epoch ?? 0, seq: 0 });
      const read = await rpc(
        link,
        'tails.read',
        { ferretId: ferret, epoch: from.epoch, after: from.seq },
        undefined,
        wanted,
      );
      const parsed = read.ok ? ReadShape.safeParse(read.value) : undefined;
      if (!wanted() || parsed === undefined || !parsed.success) return false;
      const now = window.head();
      if (now?.epoch !== held?.epoch || now?.seq !== held?.seq) return false;
      if (parsed.data.records.length === 0) return head === null || head.seq === 0 || holds(held, head);
      const records = parsed.data.records.map(fromWire);
      if (parsed.data.gapBefore) window.reset(records);
      else for (const record of records) window.push(record);
    }
    return false;
  };

  /** Brings one ferret's window up to `want` from the log; `false` when a read failed or the host had nothing more to give. */
  const pull = async (link: Link, ferret: string, entry: Followed, want: HeadWire): Promise<boolean> => {
    for (;;) {
      if (!alive(link, ferret, entry)) return false;
      if (reached(entry, want)) return true;
      const held = entry.window.head();
      // Nothing held of this epoch: start from the newest rows the window keeps, not from the beginning of the log.
      const fresh = held === undefined || held.epoch !== want.epoch;
      const after = fresh ? Math.max(0, want.seq - limits.records) : (held as HeadWire).seq;
      const read = await rpc(link, 'tails.read', { ferretId: ferret, epoch: want.epoch, after });
      if (!read.ok || !alive(link, ferret, entry)) return false;
      const parsed = ReadShape.safeParse(read.value);
      // The host answered nothing past what is held although its head is further: never "caught up" from that.
      if (!parsed.success || parsed.data.records.length === 0) return false;
      const records: TailRecord[] = parsed.data.records.map(fromWire);
      if (fresh || parsed.data.gapBefore) entry.window.reset(records);
      else for (const record of records) entry.window.push(record);
    }
  };

  /** The next try for a ferret, after a pause that grows with every failure in a row. At most one is waiting. */
  const retryLater = (link: Link, ferret: string, entry: Followed): void => {
    if (!alive(link, ferret, entry)) return;
    quiet(entry);
    entry.failures += 1;
    entry.retry = deps.clock.after(milliseconds(backoff(entry.failures)), () => {
      entry.retry = undefined;
      void converge(link, ferret, entry, undefined);
    });
  };

  /** Asks for the ferret to be caught up to `target` (and anything newer asked meanwhile); coalesced: one catch-up per ferret. */
  const catchUp = (link: Link, ferret: string, entry: Followed, target: HeadWire | undefined): Promise<boolean> => {
    if (target !== undefined && newer(target, entry.want)) entry.want = target;
    if (entry.running !== undefined) return entry.running;
    let mine!: Promise<boolean>;
    mine = (async () => {
      // One turn first: the promise is stored before this can finish, so its own clean-up (below) is the last word.
      await Promise.resolve();
      let done = true;
      try {
        while (entry.want !== undefined && !reached(entry, entry.want)) {
          if (!(await pull(link, ferret, entry, entry.want))) {
            done = false;
            break;
          }
        }
      } finally {
        // A link that was replaced meanwhile cleared this already: a newer run is not this one's to clear.
        if (entry.running === mine) entry.running = undefined;
      }
      if (!alive(link, ferret, entry)) return false;
      if (done) {
        quiet(entry);
        entry.failures = 0;
        deps.onCaughtUp?.(ferret);
      } else retryLater(link, ferret, entry);
      return done;
    })();
    entry.running = mine;
    return mine;
  };

  /** Tells the host to tail the ferret (as remembered) and answers the head it names; `undefined` when that did not happen. */
  const attachOn = (link: Link, ferret: string, entry: Followed): Promise<HeadWire | null | undefined> =>
    serial(ferret, async () => {
      // Detached, or attached again, while this waited its turn: the request is not this entry's any more.
      if (!alive(link, ferret, entry) || entry.attach === undefined) return undefined;
      const selection = entry.attach;
      const attached = await rpc(link, 'tails.attach', { ferretId: ferret, ...selection }, undefined, () =>
        alive(link, ferret, entry),
      );
      if (!attached.ok || !alive(link, ferret, entry)) return undefined;
      entry.confirmed = link;
      entry.acknowledged = selection;
      return attached.value;
    });

  /** Whatever one ferret still needs on this link: its attachment told to the host, then its window brought up to the head. */
  const converge = async (
    link: Link,
    ferret: string,
    entry: Followed,
    target: HeadWire | undefined,
  ): Promise<boolean> => {
    if (!alive(link, ferret, entry)) return false;
    let head = target;
    if (entry.attach !== undefined && entry.confirmed !== link) {
      const attached = await attachOn(link, ferret, entry);
      if (!alive(link, ferret, entry)) return false;
      if (attached === undefined) {
        retryLater(link, ferret, entry);
        return false;
      }
      head = attached ?? undefined;
    }
    return await catchUp(link, ferret, entry, head);
  };

  /** Runs `work` for every item, at most {@link RPC_PARALLEL} at a time. */
  const forEach = async <T>(items: readonly T[], work: (item: T) => Promise<boolean>): Promise<boolean> => {
    let next = 0;
    let all = true;
    const lane = async (): Promise<void> => {
      while (next < items.length) {
        if (!(await work(items[next++] as T))) all = false;
      }
    };
    await Promise.all(Array.from({ length: Math.min(RPC_PARALLEL, items.length) }, lane));
    return all;
  };

  /** The resume is asked again later, after a pause that grows to a cap; one waits at a time, and a link that ends cancels it. */
  const retryResume = (link: Link): void => {
    if (current !== link) return;
    resumeRetry?.();
    resumeFailures += 1;
    resumeRetry = deps.clock.after(milliseconds(backoff(resumeFailures)), () => {
      resumeRetry = undefined;
      void resync(link);
    });
  };

  /** Asks the host what it holds and catches every ferret up to it. */
  const resyncAll = async (link: Link): Promise<boolean> => {
    const asked = ++tick;
    snapshots.add(asked);
    try {
      const resumed = await rpc(link, 'tails.resume', null, RESUME_DEADLINE_MS);
      if (current !== link) return false;
      if (!resumed.ok) {
        retryResume(link);
        return false;
      }
      // Nothing below waits until the whole answer is applied: what it says is as of when it was asked, and the checks that follow an
      // await are made again by whatever awaits.
      hostBoot = resumed.value.boot;
      const heads = new Map<string, HeadWire>();
      for (const item of resumed.value.ferrets) {
        // The host still tails what the daemon let go (a detach that never reached it): it is told again below, never kept.
        if (gone.has(item.ferretId)) continue;
        const entry = entryOf(item.ferretId);
        // Resume names no file: only an attach can confirm the desired transcript on this link.
        if (entry.attach === undefined) entry.confirmed = link;
        learn(item.ferretId, entry, item.registers, true);
        heads.set(item.ferretId, { epoch: item.epoch, seq: item.seq });
      }
      const unreadable = resumed.value.unreadable ?? [];
      const named = new Set([...resumed.value.ferrets.map(item => item.ferretId), ...unreadable]);
      const skipped = new Set(unreadable);
      const detaches: Promise<void>[] = [];
      for (const [ferret, detached] of gone) {
        // Retirement has one owner (retireGone); a pending parked read is still a detach duty.
        if (!finished(detached) || named.has(ferret)) detaches.push(sendDetach(link, ferret, detached));
      }
      // A ferret whose log did not answer is neither empty nor lost: the link is not whole, and the resume is asked again.
      if (unreadable.length === 0) resumeFailures = 0;
      else retryResume(link);
      const [whole] = await Promise.all([
        forEach(
          [...ferrets].filter(([ferret]) => !skipped.has(ferret)),
          ([ferret, entry]) => converge(link, ferret, entry, heads.get(ferret)),
        ),
        Promise.all(detaches),
      ]);
      return whole && unreadable.length === 0 && current === link && [...gone.values()].every(finished);
    } finally {
      snapshots.delete(asked);
      retireGone();
    }
  };

  /** One catch-up of everything at a time; a request that arrives while one runs is one more run after it. */
  const resync = (link: Link): Promise<boolean> => {
    if (resyncing !== undefined) {
      resyncAgain = true;
      return resyncing;
    }
    const mine: Promise<boolean> = (async () => {
      let whole: boolean;
      do {
        resyncAgain = false;
        whole = await resyncAll(link);
      } while (resyncAgain && current === link);
      return whole;
    })().finally(() => {
      if (resyncing === mine) resyncing = undefined;
    });
    resyncing = mine;
    return mine;
  };

  const hear = (link: Link, body: unknown): void => {
    const parsed = LiveSchema.safeParse(body);
    if (!parsed.success) return;
    if ('lost' in parsed.data) {
      void resync(link);
      return;
    }
    const entry = ferrets.get(parsed.data.ferretId);
    if (entry === undefined) return;
    const record = parsed.data.record;
    const held = entry.window.head();
    // Next in line: the one after the newest held, or the very first record of a window that holds nothing.
    const next = held === undefined ? record.seq === 1 : held.epoch === record.epoch && record.seq === held.seq + 1;
    if (entry.running === undefined && next) {
      entry.window.push(fromWire(record));
      return;
    }
    if (held !== undefined && held.epoch === record.epoch && record.seq <= held.seq) return; // already held
    // Not next in line (a gap, a ferret not caught up yet, or a catch-up in progress): the log is asked, not guessed at.
    void catchUp(link, parsed.data.ferretId, entry, { epoch: record.epoch, seq: record.seq });
  };

  const follow = (link: Link): void => {
    live = link.peer.open(LIVE_TOPIC, 'none', event => {
      if (current !== link) return;
      if (event.kind === 'item') hear(link, event.body);
      else if (event.kind === 'reset') void resync(link);
      else {
        live = undefined;
        // The host ended the stream on a link that is still up (busy): follow again, then catch up on what it missed. A host
        // that does not serve it at all (unknown-method) is not asked again until the next return of the link.
        if (event.error?.code !== 'unknown-method')
          reopen = deps.clock.after(milliseconds(REFOLLOW_MS), () => {
            reopen = undefined;
            if (current !== link) return;
            follow(link);
            void resync(link);
          });
      }
    });
  };

  const quietAll = (): void => {
    live?.();
    live = undefined;
    reopen?.();
    reopen = undefined;
    resumeRetry?.();
    resumeRetry = undefined;
    resumeFailures = 0;
    for (const stop of stops) stop();
    stops = [];
    // What a link that is over was doing is not what the next one does: its calls answer nothing, and a catch-up still waiting on
    // one must not be what the next link's request is joined to.
    resyncing = undefined;
    resyncAgain = false;
    snapshots.clear();
    for (const token of gone.values()) {
      quietGone(token);
      token.running = undefined;
      token.failures = 0;
    }
    retireGone();
    for (const entry of ferrets.values()) {
      quiet(entry);
      entry.failures = 0;
      entry.running = undefined;
    }
  };

  return {
    feed: createTailFeed({ get: windowOf }),
    view: windowOf,
    link: async via => {
      quietAll();
      const link: Link = { peer: via };
      current = link;
      // The host of this link has not named its start yet: until its resume does, an update speaks for itself.
      hostBoot = undefined;
      stops = [
        via.onEvent('tails.registers', body => {
          const parsed = EventShape.safeParse(body);
          const entry = parsed.success ? ferrets.get(parsed.data.ferretId) : undefined;
          if (current === link && parsed.success && entry !== undefined)
            learn(parsed.data.ferretId, entry, parsed.data.registers, false);
        }),
      ];
      // The stream is opened BEFORE the host is asked what it holds: a record committed after that answer is then on the stream.
      follow(link);
      return await resync(link);
    },
    unlink: () => {
      current = undefined;
      quietAll();
    },
    attach: async (ferret, harness, file, more) => {
      const detached = gone.get(ferret);
      if (detached !== undefined) quietGone(detached);
      gone.delete(ferret);
      const entry = entryOf(ferret);
      entry.attach = {
        harness,
        file,
        ...(more?.format === undefined ? {} : { format: more.format }),
        ...(more?.session === undefined ? {} : { session: more.session }),
        ...(more?.unsettled === true ? { unsettled: true as const } : {}),
      };
      entry.confirmed = undefined;
      const link = current;
      if (link === undefined) return undefined;
      const head = await attachOn(link, ferret, entry);
      if (head === undefined) {
        // Not told to the host (it was busy, refused, or its log would not answer): remembered, and tried again later.
        retryLater(link, ferret, entry);
        return undefined;
      }
      if (alive(link, ferret, entry)) await catchUp(link, ferret, entry, head ?? undefined);
      return head;
    },
    detach: async ferret => {
      const entry = ferrets.get(ferret);
      if (entry === undefined) return;
      quiet(entry);
      ferrets.delete(ferret);
      // A window somebody follows is parked at once (before any await), so a revive that comes meanwhile goes on with it.
      const { window } = entry;
      // A desired file is not a proven selection. A new link also needs its own ACK before claiming that attachment.
      const file =
        entry.acknowledged === entry.attach && (current === undefined || entry.confirmed === current)
          ? entry.acknowledged?.file
          : undefined;
      const token: Gone = { told: false, window, file, failures: 0 };
      gone.set(ferret, token);
      if (window.followed()) {
        const release = window.whenUnfollowed(() => {
          if (parked.get(ferret)?.window === window) parked.delete(ferret);
          retireGone();
        });
        parked.set(ferret, { window, release });
      }
      const link = current;
      // Without a link nobody is told: the next link says so.
      if (link === undefined) {
        token.sealed = ++tick;
        return;
      }
      await sendDetach(link, ferret, token);
      retireGone();
    },
    fence: async ferret => {
      if (deps.onThisMachine?.(ferret) === false) return undefined;
      const link = current;
      if (link === undefined) return undefined;
      const answer = await rpc(link, 'tails.fence', { ferretId: ferret }, FENCE_DEADLINE_MS, () => current === link, 1);
      const parsed = answer.ok ? FenceReplySchema.safeParse(answer.value) : undefined;
      return parsed?.success === true
        ? {
            head: parsed.data.head,
            attachment: parsed.data.attachment,
            generation: parsed.data.generation,
            ...(parsed.data.source === undefined ? {} : { source: parsed.data.source }),
          }
        : undefined;
    },
    registers: ferret => ferrets.get(ferret)?.registers,
    page: async (ferret, before, max) => {
      if (deps.onThisMachine?.(ferret) === false) return olderFailure('not-on-this-machine');
      const link = current;
      if (link === undefined) return olderFailure('host-down');
      const answer = await olderRpc(link, 'tails.page', { ferretId: ferret, before: before ?? null, max });
      if (!answer.ok) return olderOf(answer.error);
      const parsed = PageShape.safeParse(answer.value);
      if (!parsed.success) return olderFailure('host-refused');
      const { records, below, head } = parsed.data;
      return {
        ok: true,
        value: {
          records: records.map(fromWire),
          below,
          head: head === null ? null : { epoch: head.epoch, seq: head.seq },
        },
      };
    },
    after: async (ferret, after, max) => {
      if (deps.onThisMachine?.(ferret) === false) return olderFailure('not-on-this-machine');
      const link = current;
      if (link === undefined) return olderFailure('host-down');
      const answer = await olderRpc(link, 'tails.after', { ferretId: ferret, after, max });
      if (!answer.ok) return olderOf(answer.error);
      const parsed = AfterShape.safeParse(answer.value);
      if (!parsed.success) return olderFailure('host-refused');
      const { records, above, head } = parsed.data;
      return {
        ok: true,
        value: {
          records: records.map(fromWire),
          above,
          head: head === null ? null : { epoch: head.epoch, seq: head.seq },
        },
      };
    },
    around: async (ferret, place, before, after) => {
      if (deps.onThisMachine?.(ferret) === false) return olderFailure('not-on-this-machine');
      const link = current;
      if (link === undefined) return olderFailure('host-down');
      const body =
        'recordId' in place
          ? { ferretId: ferret, recordId: place.recordId, before, after }
          : { ferretId: ferret, identity: place.identity, offset: place.offset, before, after };
      const answer = await olderRpc(link, 'tails.around', body);
      if (!answer.ok) return olderOf(answer.error);
      const parsed = AroundShape.safeParse(answer.value);
      if (!parsed.success) return olderFailure('host-refused');
      const { records, hit, below, above, head } = parsed.data;
      if (hit === null) return olderFailure('recordId' in place ? 'unknown-row' : 'unknown-place');
      return {
        ok: true,
        value: {
          records: records.map(fromWire),
          hit,
          below,
          above,
          head: head === null ? null : { epoch: head.epoch, seq: head.seq },
        },
      };
    },
    search: async (ferret, query) => {
      if (deps.onThisMachine?.(ferret) === false) return olderFailure('not-on-this-machine');
      const link = current;
      if (link === undefined) return olderFailure('host-down');
      const body = { ferretId: ferret, query: query.text, kinds: [...query.kinds], before: query.before ?? null };
      const answer = await olderRpc(link, 'tails.search', body);
      if (!answer.ok) return olderOf(answer.error);
      const parsed = SearchShape.safeParse(answer.value);
      if (!parsed.success) return olderFailure('host-refused');
      const { records, more, scanned } = parsed.data;
      return {
        ok: true,
        value: {
          records: records.map(fromWire),
          more: more === null ? null : { epoch: more.epoch, seq: more.seq },
          scanned,
        },
      };
    },
    record: async (ferret, recordId) => {
      if (deps.onThisMachine?.(ferret) === false) return olderFailure('not-on-this-machine');
      const link = current;
      if (link === undefined) return olderFailure('host-down');
      const answer = await olderRpc(link, 'tails.record', { ferretId: ferret, recordId });
      if (!answer.ok) return olderOf(answer.error);
      const parsed = RecordShape.safeParse(answer.value);
      if (!parsed.success) return olderFailure('host-refused');
      const { record } = parsed.data;
      return { ok: true, value: { record: record === null ? null : fromWire(record) } };
    },
    linked: () => current !== undefined,
    retained: () => ({ following: ferrets.size, detached: gone.size, parked: parked.size, lanes: lanes.size }),
  };
}
