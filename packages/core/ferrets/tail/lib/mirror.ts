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
 * The mirror is memory only on purpose: a daemon that restarts has nothing to lose, and its first resume rebuilds every window
 * from the host's log.
 */
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import type { BusError, BusPeer, BusRequestId, BusResult } from '@ferretry/kernel/contract/bus';
import { milliseconds } from '@ferretry/std';
import type { FerretTailView, RegisterSnapshot, TailFeed, TailRecord } from '../../contract/index.ts';
import { parseSavedRegisters } from '../../daemon/lib/tail/registers.ts';
import { type HeadWire, LIVE_TOPIC, LiveSchema, type TailsApi, WireRecordSchema, fromWire } from './api.ts';
import { createTailFeed } from './feed.ts';
import { type TailWindow, type WindowLimits, WINDOW_LIMITS, createTailWindow } from './window.ts';
import { z } from 'zod';

/** How long a stream the host ended on a live link waits before it is followed again. */
export const REFOLLOW_MS = 1_000;
/** How many of the mirror's requests are out at once: the host answers one caller 16 at a time, and attach/detach need room. */
export const RPC_PARALLEL = 8;
/** How many times a request that may succeed later is sent, and the first pause between them (it doubles, up to 4 s). */
export const RPC_TRIES = 5;
export const RPC_PAUSE_MS = 100;
/** How long a ferret that could not be caught up waits before the next try. */
export const CATCH_UP_RETRY_MS = 1_000;
/** A resume names every tail, and the host reads each one's head: far more than the bus's 2 s default. */
const RESUME_DEADLINE_MS = 15_000;

export interface TailMirrorDeps {
  /** A request id nobody has used on this bus: every call here is `none`, and a repeated id would be answered from memory. */
  readonly newId: () => BusRequestId;
  readonly clock: Pick<Clock, 'after'>;
  readonly window?: WindowLimits;
  /** A ferret's registers changed (or were first learned on a return). */
  readonly onRegisters?: (ferret: string, registers: RegisterSnapshot) => void;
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
  /** Tell the host to tail a ferret's transcript, now and after every return of its link. */
  attach(ferret: string, harness: string, file: string): Promise<HeadWire | null | undefined>;
  detach(ferret: string): Promise<void>;
  registers(ferret: string): RegisterSnapshot | undefined;
  linked(): boolean;
}

interface Followed {
  readonly window: TailWindow;
  attach?: { readonly harness: string; readonly file: string };
  registers?: RegisterSnapshot;
  /** The newest head the host named for this ferret. The window is caught up when it holds it. */
  want?: HeadWire;
  /** The catch-up in progress, if any: callers that arrive while it runs ask for more and share its answer. */
  running?: Promise<boolean>;
  retry?: Cancel;
}

const EventShape = z.object({ ferretId: z.string(), registers: z.string() });
const ReadShape = z.object({ records: z.array(WireRecordSchema), gapBefore: z.boolean() });

const newer = (a: HeadWire, b: HeadWire | undefined): boolean =>
  b === undefined || a.epoch > b.epoch || (a.epoch === b.epoch && a.seq > b.seq);
/** Whether the window already holds what `want` names (or something newer). */
const holds = (held: HeadWire | undefined, want: HeadWire): boolean => held !== undefined && !newer(want, held);

/** An answer that may come out differently later (a full queue, a slow disk), as against one that never will. */
const mayPass = (error: BusError): boolean =>
  error.code === 'busy' || error.code === 'timeout' || error.code === 'failed' || error.code === 'refused';

const closedAnswer: BusResult<never> = {
  ok: false,
  error: { code: 'closed', sentence: 'The process ended before it answered; send the same request again.' },
};

export function createTailMirror(deps: TailMirrorDeps): TailMirror {
  const limits = deps.window ?? WINDOW_LIMITS;
  const ferrets = new Map<string, Followed>();
  let peer: BusPeer<TailsApi> | undefined;
  let stops: Cancel[] = [];
  let live: Cancel | undefined;
  let reopen: Cancel | undefined;
  let resyncing: Promise<void> | undefined;
  let resyncAgain = false;
  let free = RPC_PARALLEL;
  const waiting: (() => void)[] = [];

  const entryOf = (ferret: string): Followed => {
    const held = ferrets.get(ferret);
    if (held !== undefined) return held;
    const entry: Followed = { window: createTailWindow(deps.window) };
    ferrets.set(ferret, entry);
    return entry;
  };

  const learn = (ferret: string, entry: Followed, saved: string): void => {
    entry.registers = parseSavedRegisters(saved);
    deps.onRegisters?.(ferret, entry.registers);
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
    via: BusPeer<TailsApi>,
    method: K,
    body: TailsApi['methods'][K]['request'],
    deadlineMs?: number,
  ): Promise<BusResult<TailsApi['methods'][K]['response']>> => {
    let answer: BusResult<TailsApi['methods'][K]['response']> = closedAnswer;
    for (let attempt = 0; attempt < RPC_TRIES; attempt += 1) {
      if (peer !== via) return closedAnswer;
      await slot();
      try {
        answer = await via.call(
          deps.newId(),
          method,
          body,
          (deadlineMs === undefined ? undefined : { deadlineMs }) as never,
        );
      } finally {
        release();
      }
      if (answer.ok || !mayPass(answer.error)) return answer;
      if (attempt < RPC_TRIES - 1) await pause(Math.min(4_000, RPC_PAUSE_MS * 2 ** attempt));
    }
    return answer;
  };

  /** Brings one ferret's window up to `want` from the log; `false` when a read failed or the host had nothing more to give. */
  const pull = async (via: BusPeer<TailsApi>, ferret: string, entry: Followed, want: HeadWire): Promise<boolean> => {
    for (;;) {
      if (peer !== via) return false;
      const held = entry.window.head();
      if (holds(held, want)) return true;
      // Nothing held of this epoch: start from the newest rows the window keeps, not from the beginning of the log.
      const fresh = held === undefined || held.epoch !== want.epoch;
      const after = fresh ? Math.max(0, want.seq - limits.records) : (held as HeadWire).seq;
      const read = await rpc(via, 'tails.read', { ferretId: ferret, epoch: want.epoch, after });
      if (!read.ok || peer !== via) return false;
      const parsed = ReadShape.safeParse(read.value);
      // The host answered nothing past what is held although its head is further: never "caught up" from that.
      if (!parsed.success || parsed.data.records.length === 0) return false;
      const records: TailRecord[] = parsed.data.records.map(fromWire);
      if (fresh || parsed.data.gapBefore) entry.window.reset(records);
      else for (const record of records) entry.window.push(record);
    }
  };

  /** Asks for the ferret to be caught up to `target` (and anything newer asked meanwhile); coalesced: one catch-up per ferret. */
  const catchUp = (
    via: BusPeer<TailsApi>,
    ferret: string,
    entry: Followed,
    target: HeadWire | undefined,
  ): Promise<boolean> => {
    if (target !== undefined && newer(target, entry.want)) entry.want = target;
    if (entry.running !== undefined) return entry.running;
    let mine!: Promise<boolean>;
    mine = (async () => {
      // One turn first: the promise is stored before this can finish, so its own clean-up (below) is the last word.
      await Promise.resolve();
      let done = true;
      try {
        while (entry.want !== undefined && !holds(entry.window.head(), entry.want)) {
          if (!(await pull(via, ferret, entry, entry.want))) {
            done = false;
            break;
          }
        }
      } finally {
        // A link that was replaced meanwhile cleared this already: a newer run is not this one's to clear.
        if (entry.running === mine) entry.running = undefined;
      }
      // Not caught up: tried again later, for as long as this link lives.
      if (!done && peer === via && ferrets.get(ferret) === entry) {
        entry.retry?.();
        entry.retry = deps.clock.after(
          milliseconds(CATCH_UP_RETRY_MS),
          () => void catchUp(via, ferret, entry, undefined),
        );
      }
      return done;
    })();
    entry.running = mine;
    return mine;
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

  /**
   * Asks the host to start this ferret's tail. `'held'`: the host could not mask yet (`masks-unavailable`), which passes, so it is
   * asked again until it can; any other refusal stands and answers `undefined`.
   */
  const attachOn = async (
    via: BusPeer<TailsApi>,
    ferret: string,
    entry: Followed,
  ): Promise<HeadWire | null | undefined | 'held'> => {
    if (entry.attach === undefined) return undefined;
    const attached = await rpc(via, 'tails.attach', { ferretId: ferret, ...entry.attach });
    if (attached.ok) return attached.value;
    return attached.error.code === 'refused' && attached.error.reason === 'masks-unavailable' ? 'held' : undefined;
  };

  /** Asks again, after a pause, for a tail the host held back until its masks were available. */
  const reattach = (via: BusPeer<TailsApi>, ferret: string, entry: Followed): void => {
    entry.retry?.();
    entry.retry = deps.clock.after(milliseconds(REFOLLOW_MS), () => {
      entry.retry = undefined;
      if (peer !== via || ferrets.get(ferret) !== entry) return;
      void (async () => {
        const head = await attachOn(via, ferret, entry);
        if (peer !== via) return;
        if (head === 'held') reattach(via, ferret, entry);
        else if (head !== undefined) await catchUp(via, ferret, entry, head ?? undefined);
      })();
    });
  };

  /** Asks the host what it holds and catches every ferret up to it. */
  const resyncAll = async (via: BusPeer<TailsApi>): Promise<boolean> => {
    const resumed = await rpc(via, 'tails.resume', null, RESUME_DEADLINE_MS);
    if (!resumed.ok || peer !== via) return false;
    const heads = new Map<string, HeadWire | undefined>(
      resumed.value.ferrets.map(item => [item.ferretId, { epoch: item.epoch, seq: item.seq }]),
    );
    // A ferret the host no longer holds (it restarted and lost its roster) is attached again from what is remembered.
    const lost = [...ferrets].filter(([ferret]) => !heads.has(ferret));
    let whole = await forEach(lost, async ([ferret, entry]) => {
      const head = await attachOn(via, ferret, entry);
      if (head === 'held') {
        reattach(via, ferret, entry);
        return false;
      }
      if (head === undefined && entry.attach !== undefined) return false;
      heads.set(ferret, head ?? undefined);
      return true;
    });
    for (const item of resumed.value.ferrets) learn(item.ferretId, entryOf(item.ferretId), item.registers);
    if (peer !== via) return false;
    whole = (await forEach([...ferrets], ([ferret, entry]) => catchUp(via, ferret, entry, heads.get(ferret)))) && whole;
    return whole && peer === via;
  };

  /** One catch-up of everything at a time; a request that arrives while one runs is one more run after it. */
  const resync = (via: BusPeer<TailsApi>): Promise<void> => {
    if (resyncing !== undefined) {
      resyncAgain = true;
      return resyncing;
    }
    const mine: Promise<void> = (async () => {
      do {
        resyncAgain = false;
        await resyncAll(via);
      } while (resyncAgain && peer === via);
    })().finally(() => {
      if (resyncing === mine) resyncing = undefined;
    });
    resyncing = mine;
    return mine;
  };

  const hear = (via: BusPeer<TailsApi>, body: unknown): void => {
    const parsed = LiveSchema.safeParse(body);
    if (!parsed.success) return;
    if ('lost' in parsed.data) {
      void resync(via);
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
    void catchUp(via, parsed.data.ferretId, entry, { epoch: record.epoch, seq: record.seq });
  };

  const follow = (via: BusPeer<TailsApi>): void => {
    live = via.open(LIVE_TOPIC, 'none', event => {
      if (peer !== via) return;
      if (event.kind === 'item') hear(via, event.body);
      else if (event.kind === 'reset') void resync(via);
      else {
        live = undefined;
        // The host ended the stream on a link that is still up (busy): follow again, then catch up on what it missed. A host
        // that does not serve it at all (unknown-method) is not asked again until the next return of the link.
        if (event.error?.code !== 'unknown-method')
          reopen = deps.clock.after(milliseconds(REFOLLOW_MS), () => {
            reopen = undefined;
            if (peer !== via) return;
            follow(via);
            void resync(via);
          });
      }
    });
  };

  const quietAll = (): void => {
    live?.();
    live = undefined;
    reopen?.();
    reopen = undefined;
    for (const stop of stops) stop();
    stops = [];
    // What a link that is over was doing is not what the next one does: its calls answer nothing, and a catch-up still waiting on
    // one must not be what the next link's request is joined to.
    resyncing = undefined;
    resyncAgain = false;
    for (const entry of ferrets.values()) {
      quiet(entry);
      entry.running = undefined;
    }
  };

  return {
    feed: createTailFeed({ get: ferret => ferrets.get(ferret)?.window }),
    view: ferret => ferrets.get(ferret)?.window,
    link: async via => {
      quietAll();
      peer = via;
      stops = [
        via.onEvent('tails.registers', body => {
          const parsed = EventShape.safeParse(body);
          const entry = parsed.success ? ferrets.get(parsed.data.ferretId) : undefined;
          if (parsed.success && entry !== undefined) learn(parsed.data.ferretId, entry, parsed.data.registers);
        }),
      ];
      // The stream is opened BEFORE the host is asked what it holds: a record committed after that answer is then on the stream.
      follow(via);
      return await resyncAll(via);
    },
    unlink: () => {
      peer = undefined;
      quietAll();
    },
    attach: async (ferret, harness, file) => {
      const entry = entryOf(ferret);
      entry.attach = { harness, file };
      const via = peer;
      if (via === undefined) return undefined;
      const head = await attachOn(via, ferret, entry);
      if (head === 'held') {
        if (peer === via) reattach(via, ferret, entry);
        return undefined;
      }
      if (head !== undefined && peer === via) await catchUp(via, ferret, entry, head ?? undefined);
      return head;
    },
    detach: async ferret => {
      const entry = ferrets.get(ferret);
      if (entry === undefined) return;
      quiet(entry);
      ferrets.delete(ferret);
      if (peer !== undefined) await rpc(peer, 'tails.detach', { ferretId: ferret });
    },
    registers: ferret => ferrets.get(ferret)?.registers,
    linked: () => peer !== undefined,
  };
}
