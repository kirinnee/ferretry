/**
 * THE TAIL HOST's program (FT-7b): every ferret's tail in ONE process, answering the daemon over the process bus. Per ferret
 * it joins a translator, a runtime (FT-7a), a tap that reads the transcript file, the log (FT-6) and a window served as a
 * stream (sync.ts). It holds no policy about WHICH ferrets exist: the daemon says so with `tails.attach` and `tails.detach`.
 *
 * WHAT IT KEEPS ACROSS A CRASH is only what the log keeps: each tail rebuilds from its newest row (the source offset) and its
 * view (cursors, registers), and no window is loaded until something asks (S4: 300 tails serving again in 0.10 s). The 1 s
 * sweep behind the file watches is S4's advice too: inotify missed 26 events in one run while the loop stalled ~100 ms.
 */
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import type { BusPayload, BusResult } from '@ferretry/kernel/contract/bus';
import { epochMs, milliseconds } from '@ferretry/std';
import type { z } from 'zod';
import {
  type ChannelKind,
  type DeliverEventWire,
  type FerretId,
  type ProofEventWire,
  type RowsDescriptor,
  type RowsHalf,
  type SettledEventWire,
  type Translator,
  SendRequestSchema,
  deliverOf,
  wireOfProof,
  wireOfSettled,
} from '../../contract/index.ts';
import type { Masker } from '../../daemon/lib/tail/conversation.ts';
import { parseSavedRegisters, savedRegisters } from '../../daemon/lib/tail/registers.ts';
import { type TailRuntime, createTailRuntime, cursorStrings } from '../../daemon/lib/tail/runtime.ts';
import type { TailLogReader } from '../../daemon/lib/tail-log/reader.ts';
import type { TailLogRetention } from '../../daemon/lib/tail-log/retention.ts';
import type { TailLogWriter } from '../../daemon/lib/tail-log/writer.ts';
import {
  AttachSchema,
  type DetachWire,
  type FenceWire,
  FerretOnlySchema,
  AfterSchema,
  AroundSchema,
  SearchSchema,
  type HeadWire,
  LOOK_MAX_AGE_MS,
  LookSchema,
  PageSchema,
  ReadSchema,
  RecordRequestSchema,
  type RegistersWire,
  type ResumeWire,
  type TailHandler,
  type TailMethod,
  type TailStreamSource,
} from './api.ts';
import { createDelivery, routeChannels } from './channels.ts';
import { createTailSync, type TailSync } from './sync.ts';
import { createRowsTap, rowsFile, rowsSession, rowsTarget, type RowsSource } from './rows-tap.ts';
import { type Tap, type TranscriptFiles, createTap } from './taps.ts';

/** How often every tap is looked at whether or not its file said anything (S4, "Keep a 1 s sweep behind inotify"). */
export const SWEEP_MS = 1_000;
/** How often the log's retention runs (one row read per ferret when none is over). */
export const RETENTION_MS = 5 * 60_000;
const MAX_DETACH_OUTCOMES = 300;

export interface TailHostDeps {
  /** Names this start of the host: a different boot than the daemon saw means every register it held is stale. */
  readonly boot: string;
  readonly clock: Clock;
  readonly writer: TailLogWriter;
  readonly reader: TailLogReader;
  readonly retention?: Pick<TailLogRetention, 'sweepAll'>;
  readonly files: TranscriptFiles;
  /**
   * The translator of a file this host can read, or `undefined`: by the `format` when the file names one, else the harness's
   * own transcript's.
   */
  readonly translators: (harness: string, format?: string) => Translator<never> | undefined;
  /**
   * The format that is REALLY read when `harness` names `format`: a format only some harnesses may use is read as another for the
   * rest (the same file, a different reader). A tail is kept and restored by it, never by the name that was asked for.
   */
  readonly readerFormat?: (harness: string, format: string | undefined) => string | undefined;
  readonly masker: Masker;
  /** One turn-taker for all taps (`TapDeps.turn`). */
  readonly turn?: (() => Promise<void>) | undefined;
  /** A ferret's registers changed. */
  readonly emit: (event: RegistersWire) => void;
  /**
   * The channels a harness (or, when its file names a `format`, that format's half) is sent through, in the order its plugin
   * names them. None: every send is refused (S-3).
   */
  readonly channelsOf?: (harness: string, format?: string) => readonly ChannelKind[];
  /**
   * What a ferret whose tail file is a DATABASE is read with: the half's rows (which tables, which events) and one source per
   * database (a read-only connection on a worker thread). Absent: such a ferret is refused.
   */
  readonly rows?: {
    readonly of: (harness: string, format?: string) => RowsHalf | undefined;
    readonly source: (file: string, descriptor: RowsDescriptor) => RowsSource;
  };
  /** What came of a send: the channel's one answer for an attempt, and a proof the harness's own record gave. */
  readonly send: {
    /** Announces one attempt for the daemon's channel to carry. `false`: it was not announced (nothing left). */
    readonly deliver: (event: DeliverEventWire) => boolean;
    readonly settled: (event: SettledEventWire) => void;
    readonly proof: (event: ProofEventWire) => void;
  };
  /** The live ring's size (tests make it small). */
  readonly ring?: { readonly items: number; readonly bytes: number };
}

export interface TailHost {
  /** What the bus engine of this process answers and serves. `sources` is live: an attach adds a stream to it. */
  readonly methods: Record<string, TailMethod>;
  readonly handlers: Record<string, TailHandler>;
  readonly sources: Record<string, TailStreamSource>;
  start(): void;
  /** Resource counts only, for lifecycle diagnostics. */
  retained(): { tails: number; operations: number };
  /** Stops the taps, saves what waits and writes what is queued. */
  stop(): Promise<void>;
}

interface Tail {
  readonly runtime: TailRuntime<never>;
  readonly tap: Tap;
  file: string;
  /** Which translator this tail was built with: another one needs another tail. */
  readonly reads: string;
  /** The registers last announced, as saved text: a change is told once. */
  told: string;
  /** Ends what tells the daemon about this tail's sends. */
  readonly unhook: readonly Cancel[];
}

/** Who reads a file: the harness's own translator, or the half of the format it names. */
interface Route {
  readonly harness: string;
  readonly format: string | undefined;
}
const FORMAT_READS = 'format:';
const HARNESS_READS = 'harness:';
const readsOf = ({ harness, format }: Route): string =>
  format === undefined ? `${HARNESS_READS}${harness}` : `${FORMAT_READS}${format};${HARNESS_READS}${harness}`;
/** Which reader a tail was built with, as it is kept: a database tail is another tail than a transcript one of the same harness. */
const tailReads = (route: Route, rows: RowsHalf | undefined): string =>
  rows === undefined ? readsOf(route) : `${readsOf(route)}:rows`;
/** A named reader's eligibility belongs to its saved harness, never to the harness attaching after a restart. */
const routeOf = (reads: string | undefined): Route | undefined => {
  if (reads?.startsWith(HARNESS_READS)) return { harness: reads.slice(HARNESS_READS.length), format: undefined };
  const split = reads?.lastIndexOf(`;${HARNESS_READS}`) ?? -1;
  return reads?.startsWith(FORMAT_READS) && split > FORMAT_READS.length
    ? { format: reads.slice(FORMAT_READS.length, split), harness: reads.slice(split + HARNESS_READS.length + 1) }
    : undefined;
};

const refused = (reason: string): BusResult<never> => ({
  ok: false,
  error: { code: 'refused', reason, sentence: 'The Tail host refused this request.' },
});

/** A durable source selection has no conversation head until its first row commits. */
const recordHead = (head: HeadWire | undefined): HeadWire | null =>
  head === undefined || head.seq === 0 ? null : head;

export function createTailHost(deps: TailHostDeps): TailHost {
  const sync: TailSync = createTailSync({
    reader: deps.reader,
    ready: () => deps.masker.ready?.() !== false,
    // This start of the host: a version of the live stream from any other start is not honoured.
    epoch: deps.clock.nowMs(),
    ...(deps.ring === undefined ? {} : { ring: deps.ring }),
  });
  const delivery = createDelivery({ clock: deps.clock, announce: deps.send.deliver });
  const tails = new Map<string, Tail>();
  // One flag per recent detach. Unknown history never proves a file was fully read, including after eviction or restart.
  /** Which attachment of a ferret is current: every attach starts another, so a fence can say whether two of them saw the same one. */
  const attachments = new Map<string, number>();
  let attachmentCount = 0;
  const newAttachment = (ferret: string): void => void attachments.set(ferret, ++attachmentCount);
  const outcomes = new Map<string, { readonly unread: boolean; readonly source?: string }>();
  /** `source`: the proved source of the file read to its end; only ever kept with a clean (not unread) detach. */
  const rememberOutcome = (ferret: string, unread: boolean, source?: string): void => {
    outcomes.delete(ferret);
    outcomes.set(ferret, unread || source === undefined ? { unread } : { unread, source });
    if (outcomes.size > MAX_DETACH_OUTCOMES) {
      for (const oldest of outcomes.keys()) {
        outcomes.delete(oldest);
        break;
      }
    }
  };
  /** An operation owns its attachment until all reads and cleanup have settled. Retries of a pending detach join it. */
  const lanes = new Map<
    string,
    { readonly kind: 'attach' | 'detach' | 'fence'; readonly done: Promise<BusResult<BusPayload>> }
  >();
  let stopped = false;
  let stops: Cancel[] = [];
  const masksReady = (): boolean => deps.masker.ready?.() !== false;

  const announce = (ferret: string, tail: Tail): void => {
    const registers = savedRegisters(tail.runtime.registers());
    if (registers === tail.told) return;
    tail.told = registers;
    deps.emit({ ferretId: ferret, registers });
  };

  const attach = async (
    ferret: string,
    harness: string,
    file: string,
    format: string | undefined,
    session: string | undefined,
    unsettled: boolean,
  ): Promise<BusResult<HeadWire | null>> => {
    newAttachment(ferret);
    outcomes.delete(ferret);
    // Who reads this file is the EFFECTIVE reader: a live reattach by another harness of a format that is not its own changes it.
    const asked: Route = { harness, format: deps.readerFormat?.(harness, format) ?? format };
    const rows = session === undefined ? undefined : deps.rows?.of(harness, asked.format);
    if (session !== undefined && rows === undefined) return refused('unknown-harness');
    // What the tap is told it follows: a transcript file, or a database and the session of it.
    const target = session === undefined ? file : rowsTarget(file, session);
    let held = tails.get(ferret);
    // The file is now read by another translator (another harness, or another kind of file): the old one drains what it
    // still holds and is let go, so no byte is read by the wrong one. An unknown one leaves the old tail as it is.
    if (held !== undefined && held.reads !== tailReads(asked, rows)) {
      if (deps.translators(harness, asked.format) === undefined) return refused('unknown-harness');
      if (!(await letGo(ferret, held, unsettled))) return refused('transcript-unreadable');
      held = undefined;
    }
    if (held !== undefined) {
      if (!(await held.tap.follow(target, unsettled))) return refused('transcript-unreadable');
      held.file = file;
      // A log that did not answer is not an empty one: the daemon is told so and asks again.
      const head = await sync.head(ferret);
      return head.ok ? { ok: true, value: recordHead(head.value) } : refused('log-unreadable');
    }
    return await open(ferret, asked, file, true, unsettled, session);
  };

  /** Ends a tail whose translator is changing, once all it can read of its file (or the gap for the rest) is in the log. */
  const letGo = async (ferret: string, tail: Tail, unsettled = false): Promise<boolean> => {
    if (!(await tail.tap.retire(unsettled))) return false;
    await detach(ferret);
    outcomes.delete(ferret);
    return true;
  };

  /**
   * A new tail on `file`. `dealWithOld`: the log may say another translator was on the saved file (a host that died around a
   * route switch); that rest is then read by ITS translator first, never by this one.
   */
  const open = async (
    ferret: string,
    asked: Route,
    file: string,
    dealWithOld: boolean,
    unsettled = false,
    session?: string,
  ): Promise<BusResult<HeadWire | null>> => {
    newAttachment(ferret);
    const { harness, format } = asked;
    const reads = readsOf(asked);
    const rows = session === undefined ? undefined : deps.rows?.of(harness, format);
    if (session !== undefined && rows === undefined) return refused('unknown-harness');
    const target = session === undefined ? file : rowsTarget(file, session);
    const translator = deps.translators(harness, format);
    if (translator === undefined) return refused('unknown-harness');
    const id = ferret as FerretId;
    if (!(await deps.writer.ensureFormat(id))) return refused('log-unreadable');
    const [resume, head] = await Promise.all([deps.reader.resume(id), deps.reader.head(id)]);
    if (!resume.ok || !head.ok) return refused('log-unreadable');
    // The saved cursors are checked against the masks like any other text: with none to check them against, nothing starts.
    const masker = deps.masker.forFerret?.(ferret) ?? deps.masker;
    let runtime: TailRuntime<never>;
    let restoredFile: string | undefined;
    let old: Route | undefined;
    let said = false;
    let prepared = false;
    try {
      if (
        head.value !== undefined &&
        masker.prepare !== undefined &&
        !(await masker.prepare(cursorStrings(head.value.cursors, 64 * 1024) ?? []).catch(() => false))
      )
        return refused('masks-unavailable');
      runtime = createTailRuntime<never>({
        ferret: id,
        boot: deps.boot,
        translator,
        reads,
        masker,
        log: deps.writer,
        channel: routeChannels(delivery.channels(ferret, deps.channelsOf?.(harness, format) ?? [])),
        clock: deps.clock,
        ...(resume.value === undefined ? {} : { resumeAt: resume.value.sourceOffset }),
        // The log's own head anchors the gap row of every incident of a rows source: it only goes up and outlives a lost checkpoint entry.
        ...(head.value === undefined
          ? {}
          : {
              head: head.value.version,
              cursor: head.value.cursors,
              restored: parseSavedRegisters(head.value.registers),
            }),
      });
      restoredFile = rows === undefined ? runtime.currentFile() : undefined;
      const saved = rows === undefined ? runtime.currentReads() : undefined;
      const taken = restoredFile !== undefined && saved !== reads;
      if (taken && dealWithOld) {
        const before = routeOf(saved);
        if (before !== undefined && deps.translators(before.harness, before.format) !== undefined) old = before;
        else {
          // Nothing can read the rest of that file any more: one gap says so.
          const gap = await runtime.ingest({
            input: {
              source: 'transcript',
              file: restoredFile as string,
              from: runtime.position(restoredFile as string),
              bytes: new Uint8Array(),
              lost: { why: 'source-unreadable' },
            },
          });
          if (!gap.ok) return refused(gap.error.kind === 'masks-unavailable' ? 'masks-unavailable' : 'log-unreadable');
          said = true;
        }
      }
      if (old === undefined) {
        // A file another translator was on is never followed from: what could be read of it has been.
        if (rows === undefined && (restoredFile === undefined || taken)) {
          const selected = await runtime.select(file);
          if (!selected.ok) {
            await runtime.flush();
            return refused(selected.error.kind === 'masks-unavailable' ? 'masks-unavailable' : 'log-unreadable');
          }
          restoredFile = file;
        }
        prepared = true;
      }
    } finally {
      masker.done?.();
      // Refused preparation never owns a live tail either.
      if (!prepared) deps.masker.releaseFerret?.(ferret);
    }
    if (old !== undefined) {
      const earlier = await open(ferret, old, restoredFile as string, true);
      if (!earlier.ok) return earlier;
      // The old file's producer may not have been said to be done (the attach that timed out is this one): that is a gap, never silence.
      if (!(await letGo(ferret, tails.get(ferret) as Tail, unsettled))) return refused('transcript-unreadable');
      return await open(ferret, asked, file, false, false, session);
    }
    sync.attach(ferret, recordHead(head.value?.version) ?? undefined);
    const previousFile = restoredFile ?? file;
    const onIngest = (): void => {
      const held = tails.get(ferret);
      if (held !== undefined) announce(ferret, held);
      // Never rejects: a log that does not answer leaves the ferret stale, and the sweep below tries it again.
      void sync.refresh(ferret);
    };
    const tail: Tail = {
      runtime,
      file: previousFile,
      reads: tailReads(asked, rows),
      told: savedRegisters(runtime.registers()),
      unhook: [
        runtime.onSettled(settled => deps.send.settled(wireOfSettled(ferret, settled))),
        runtime.onProof(proof => deps.send.proof(wireOfProof(ferret, proof))),
      ],
      tap:
        rows === undefined || deps.rows === undefined
          ? createTap({ file: previousFile, files: deps.files, runtime, clock: deps.clock, onIngest, turn: deps.turn })
          : createRowsTap({
              target,
              open: at => (deps.rows as NonNullable<typeof deps.rows>).source(rowsFile(at), rows.descriptor),
              session: rowsSession,
              half: rows,
              runtime,
              clock: deps.clock,
              onIngest,
            }),
    };
    tails.set(ferret, tail);
    if (said) void sync.refresh(ferret);
    if (previousFile === file) tail.tap.poke();
    else {
      if (!(await tail.tap.follow(file, unsettled))) return refused('transcript-unreadable');
      tail.file = file;
    }
    return { ok: true, value: recordHead(head.value?.version) };
  };

  const detach = async (ferret: string): Promise<BusResult<DetachWire>> => {
    const tail = tails.get(ferret);
    if (tail !== undefined) {
      tails.delete(ferret);
      // What the tail still waits on is told unknown BEFORE its listeners end, so the daemon hears it.
      delivery.release(ferret);
      // One turn of the clock, so the runtime has passed those answers on before its listeners end.
      await deps.clock.sleep(milliseconds(0));
      // Shutdown resumes from the saved cursor. An explicit detach owns the final snapshot read, including missed wakes.
      const unread = stopped || !(await tail.tap.drain());
      const source = unread ? undefined : tail.tap.drainedSource?.();
      tail.tap.stop();
      await tail.tap.settled();
      await tail.runtime.flush();
      // A database connection that was not confirmed let go is reported as an incomplete detach, never as a clean one.
      const clean = !unread && tail.tap.unreleased?.() !== true;
      rememberOutcome(ferret, !clean, clean ? source : undefined);
      for (const stop of tail.unhook) stop();
      sync.detach(ferret);
      deps.masker.releaseFerret?.(ferret);
    }
    // Read after the tap settled and the runtime flushed. A lost answer retains only its bounded read-completeness flag.
    const head = await sync.head(ferret);
    const outcome = outcomes.get(ferret);
    return head.ok
      ? {
          ok: true,
          value: {
            head: recordHead(head.value),
            ...((outcome?.unread ?? true) ? { unread: true as const } : {}),
            ...(outcome?.unread === false && outcome.source !== undefined ? { source: outcome.source } : {}),
          },
        }
      : refused('log-unreadable');
  };

  /**
   * The fence: the transcript read through its current end (the same snapshot a detach or a switch takes, without stopping anything),
   * then the log head. Refused when that read was not complete (an unfinished line, an unreadable or missing file), because a head
   * taken without it would not separate what was written before from what came after.
   */
  const fence = async (ferret: string): Promise<BusResult<FenceWire>> => {
    const tail = tails.get(ferret);
    if (tail === undefined || stopped) return refused('not-tailed');
    const attachment = attachments.get(ferret);
    if (attachment === undefined) return refused('not-tailed');
    if (!(await tail.tap.drain()) || tails.get(ferret) !== tail || stopped) return refused('fence-incomplete');
    // Taken at once: it is the file THIS drain read through its end, and it is what the rows below the head came from.
    const source = tail.tap.drainedSource?.();
    const generation = tail.tap.generation?.() ?? 0;
    await tail.runtime.flush();
    const head = await sync.head(ferret);
    // An attach that came in meanwhile (the lane serializes them, so this is a guard) makes the pair unprovable. So does a change
    // of the followed file after the drain (a wake read B, or the same path's first file back): rows of another generation are in the
    // head, and the generation said here would be a claim about rows it did not read.
    if (attachments.get(ferret) !== attachment || (tail.tap.generation?.() ?? 0) !== generation)
      return refused('fence-incomplete');
    return head.ok
      ? {
          ok: true,
          value: {
            head: recordHead(head.value),
            ...(source === undefined ? {} : { source }),
            attachment: `${deps.boot}:${attachment}`,
            generation,
          },
        }
      : refused('log-unreadable');
  };

  const serial = (
    ferret: string,
    kind: 'attach' | 'detach' | 'fence',
    work: () => Promise<BusResult<BusPayload>>,
  ): Promise<BusResult<BusPayload>> => {
    const prior = lanes.get(ferret);
    if (kind === 'detach' && prior?.kind === 'detach') return prior.done;
    const done = (prior?.done ?? Promise.resolve()).then(work, work);
    const lane = { kind, done };
    lanes.set(ferret, lane);
    void done
      .finally(() => {
        if (lanes.get(ferret) === lane) lanes.delete(ferret);
      })
      .catch(() => undefined);
    return done;
  };

  /** Parses a request body once, at the boundary: what does not fit its schema is refused, never half-read. */
  const handle =
    <S extends z.ZodType>(schema: S, run: (body: z.infer<S>) => Promise<BusResult<BusPayload>>): TailHandler =>
    async body => {
      const parsed = schema.safeParse(body);
      return parsed.success ? await run(parsed.data) : refused('bad-request');
    };

  const handlers: Record<string, TailHandler> = {
    'tails.attach': handle(AttachSchema, body =>
      serial(body.ferretId, 'attach', () =>
        stopped
          ? Promise.resolve(refused('stopped'))
          : attach(body.ferretId, body.harness, body.file, body.format, body.session, body.unsettled === true),
      ),
    ),
    'tails.detach': handle(FerretOnlySchema, body => serial(body.ferretId, 'detach', () => detach(body.ferretId))),
    'tails.fence': handle(FerretOnlySchema, body => serial(body.ferretId, 'fence', () => fence(body.ferretId))),
    'tails.resume': async () => {
      const ferrets: ResumeWire['ferrets'][number][] = [];
      const unreadable: string[] = [];
      for (const ferret of [...tails.keys()]) {
        const head = await sync.head(ferret);
        const tail = tails.get(ferret);
        if (tail === undefined) continue;
        // Named, never left out: a ferret missing from the answer reads as "the host lost it" and an empty log alike.
        if (!head.ok) unreadable.push(ferret);
        else if (head.value !== undefined && head.value.seq > 0)
          ferrets.push({
            ferretId: ferret,
            epoch: head.value.epoch,
            seq: head.value.seq,
            registers: savedRegisters(tail.runtime.registers()),
          });
      }
      return { ok: true, value: { boot: deps.boot, ferrets, unreadable } };
    },
    // One attempt for a ferret's tail: answered once the tail HAS it; what the channel made of it comes as `tails.settled`.
    'tails.send': handle(SendRequestSchema, async body => {
      const tail = tails.get(body.ferretId);
      if (tail === undefined) return refused('no-tail');
      await tail.runtime.deliver(deliverOf(body));
      return { ok: true, value: null };
    }),
    // The daemon's answer for an attempt it was told of (`tails.deliver`): the first matching one settles it, any other is ignored.
    'tails.delivered': async body => {
      delivery.answered(body);
      return { ok: true, value: null };
    },
    // A pane look joins the ferret's ONE translate lane, behind or ahead of its file reads in arrival order; the lane's own deadline
    // drops one that waited, and an old one is refused here, so a look can never hold a file read for long.
    'tails.look': handle(LookSchema, async body => {
      const tail = tails.get(body.ferretId);
      if (tail === undefined) return refused('no-tail');
      if (!masksReady()) return refused('masks-unavailable');
      if (deps.clock.nowMs() - epochMs(body.at) > LOOK_MAX_AGE_MS) return refused('stale');
      const taken = await tail.runtime.ingest({ input: { source: 'pane', look: body.look, at: body.at } });
      if (!taken.ok) return refused('look-not-taken');
      announce(body.ferretId, tail);
      void sync.refresh(body.ferretId);
      return { ok: true, value: null };
    }),
    // The rows before a version, read from the log alone: it needs no tail, so an ended ferret answers as a live one does.
    'tails.page': handle(PageSchema, async body => {
      if (!masksReady()) return refused('masks-unavailable');
      const page = await sync.page(body.ferretId, body.before ?? undefined, body.max);
      if (page === 'unknown-row') return refused('unknown-row');
      return page === undefined ? refused('log-unreadable') : { ok: true, value: page };
    }),
    // The mirror image: the rows after a version, from the same log.
    'tails.after': handle(AfterSchema, async body => {
      if (!masksReady()) return refused('masks-unavailable');
      const later = await sync.after(body.ferretId, body.after, body.max);
      if (later === 'unknown-row') return refused('unknown-row');
      return later === undefined ? refused('log-unreadable') : { ok: true, value: later };
    }),
    // The rows around the line of a transcript that STARTS at a place: found by (identity, start), never by an offset alone.
    'tails.around': handle(AroundSchema, async body => {
      if (!masksReady()) return refused('masks-unavailable');
      const place = 'recordId' in body ? { recordId: body.recordId } : { identity: body.identity, offset: body.offset };
      const found = await sync.around(body.ferretId, place, body.before, body.after);
      return found === undefined ? refused('log-unreadable') : { ok: true, value: found };
    }),
    // One bounded look through the log for rows that may hold the words (newest first); the daemon masks them and decides.
    'tails.search': handle(SearchSchema, async body => {
      if (!masksReady()) return refused('masks-unavailable');
      const found = await sync.search(body.ferretId, {
        text: body.query,
        kinds: body.kinds,
        before: body.before ?? undefined,
      });
      return found === undefined ? refused('log-unreadable') : { ok: true, value: found };
    }),
    'tails.record': handle(RecordRequestSchema, async body => {
      if (!masksReady()) return refused('masks-unavailable');
      const found = await sync.record(body.ferretId, body.recordId);
      if (found === 'too-large') return refused('record-too-large');
      return found === undefined ? refused('log-unreadable') : { ok: true, value: found };
    }),
    'tails.read': handle(ReadSchema, async body => {
      if (!masksReady()) return refused('masks-unavailable');
      const read = await sync.read(body.ferretId, body.epoch, body.after);
      return read === undefined ? refused('log-unreadable') : { ok: true, value: read };
    }),
  };
  const methods: Record<string, TailMethod> = Object.fromEntries(
    Object.keys(handlers).map(name => [name, { effect: 'none' } satisfies TailMethod]),
  );

  return {
    methods,
    handlers,
    sources: sync.sources,
    retained: () => ({ tails: tails.size, operations: lanes.size }),
    start: () => {
      stops = [
        ...(deps.masker.onReady === undefined ? [] : [deps.masker.onReady(() => sync.wake())]),
        deps.clock.every(milliseconds(SWEEP_MS), () => {
          for (const tail of tails.values()) tail.tap.poke();
          // A ferret whose rows could not be published (the log did not answer) is tried again, not forgotten.
          for (const ferret of sync.stale()) void sync.refresh(ferret);
        }),
      ];
      const { retention } = deps;
      if (retention !== undefined)
        stops.push(
          deps.clock.every(milliseconds(RETENTION_MS), () => void retention.sweepAll().catch(() => undefined)),
        );
    },
    stop: async () => {
      stopped = true;
      delivery.stop();
      for (const stop of stops) stop();
      stops = [];
      await Promise.all(
        [...new Set([...tails.keys(), ...lanes.keys()])].map(ferret => serial(ferret, 'detach', () => detach(ferret))),
      );
      await deps.writer.flush();
      outcomes.clear();
    },
  };
}
