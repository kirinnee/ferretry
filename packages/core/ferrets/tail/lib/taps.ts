/** Bounded transcript reads, with one pass and one coalesced wake per ferret. */
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import { type Result, err, milliseconds } from '@ferretry/std';
import { RECORD_IDENTITY } from '../../contract/index.ts';
import { matchesProof } from '../../daemon/lib/tail/line-proof.ts';
import type { IngestFailure, TailRuntime } from '../../daemon/lib/tail/runtime.ts';

export const READ_CHUNK_BYTES = 256 * 1024;
export const MAX_LINE_BYTES = 16 * 1024 * 1024;

export interface TranscriptRead {
  readonly bytes: Uint8Array;
  readonly size: number;
  /** Device and inode, from the same descriptor as the bytes. */
  readonly identity: string;
  /** A stable generation only where the opened object reports its creation time; never the path. */
  readonly sourceId?: string;
}
export interface TranscriptFiles {
  read(file: string, from: number, max: number): Promise<Result<TranscriptRead, 'missing' | 'unreadable'>>;
  watch(file: string, wake: () => void): Cancel;
}
type TapState = 'idle' | 'missing' | 'waiting' | 'stuck';
type DrainResult = {
  readonly state: 'complete' | 'incomplete' | 'refused';
  readonly missing?: true;
};
type ReadResult = Awaited<ReturnType<TranscriptFiles['read']>>;
interface Reading {
  readonly answer: Promise<ReadResult>;
  /** Where the read started: an answer in flight for another start is not the answer to this one. */
  readonly from: number;
}
export interface Tap {
  poke(): void;
  /** Drains a snapshot of the old EOF before switching. A failed durable write retains the old file for retry. */
  follow(file: string, unsettled?: boolean): Promise<boolean>;
  /** Reads the current EOF through the same bounded drain; true only when no bytes remain unread. */
  drain(): Promise<boolean>;
  /**
   * The source (16 hex, the same value the rows of that file carry) of the file the LAST drain read through its final EOF, or
   * `undefined`: that drain was not complete, or the file has no proved source (no birth time). Never a path.
   */
  drainedSource?(): string | undefined;
  /**
   * The source generation of what this tap follows: it moves on EVERY change it observes (another file at the followed path, a
   * switch A -> B -> A at one path, a file truncated or written over, a switch of file), never back. Two reads of it that agree
   * saw one uninterrupted reading of one file, so a row ingested between them came from that reading.
   */
  generation?(): number;
  /**
   * This tail's translator is being changed: the file is drained and, when it cannot be read to its end, the same gap a switch
   * of file writes is written. `false`: the log did not take it, so the tail is kept and asked again.
   */
  retire(unsettled?: boolean): Promise<boolean>;
  state(): TapState;
  /** True when a source this tap read could not be confirmed let go (a database connection that may still be held); the file tap holds nothing. */
  unreleased?(): boolean;
  settled(): Promise<void>;
  stop(): void;
}
export interface TapDeps {
  readonly file: string;
  readonly files: TranscriptFiles;
  readonly runtime: Pick<TailRuntime<never>, 'ingest' | 'position' | 'proof' | 'skipping' | 'select'>;
  readonly clock: Pick<Clock, 'after' | 'sleep' | 'nowMs'>;
  readonly onIngest: () => void;
  /** Resolves when a piece that was read may be translated: one piece of ONE tap at a time, with a turn of the loop between two. Absent: at once. */
  readonly turn?: (() => Promise<void>) | undefined;
}

export function createTap(deps: TapDeps): Tap {
  let file = deps.file;
  let state: TapState = 'idle';
  let running: Promise<void> | undefined;
  let changing: Promise<boolean> | undefined;
  let draining: Promise<DrainResult> | undefined;
  let drainedSource: string | undefined;
  let generation = 0;
  /** A saved offset was not trusted during the current drain (its last line changed, or no proof of it was saved): that drain proves nothing. */
  let rebuilt = false;
  let nextFile: string | undefined;
  let again = false;
  let stopped = false;
  /** A switch is under way: only its own bounded drain reads, and a wake waits for what the switch came to. */
  let parked = false;
  let woken = false;
  let fromHere: number | undefined;
  let seen: string | undefined;
  let skipping = false;
  let bound: { ready: Promise<void>; end?: number } | undefined;
  let expiresAt: number | undefined;
  let progress = 0;
  let inspectedThrough = 0;
  const dataReads = new Map<string, Reading>();
  const snapshots = new Map<string, Reading>();
  const pending = new Set<{ file: string; cancel(failure: 'missing' | 'unreadable'): void }>();
  let unwatch: Cancel = deps.files.watch(file, () => poke());
  const failed = (error: IngestFailure): TapState => (error.kind === 'translator' ? 'stuck' : 'waiting');

  const read = (target: string, from: number, max: number): ReturnType<TranscriptFiles['read']> => {
    const reads = max === 0 ? snapshots : dataReads;
    const held = reads.get(target);
    if (held !== undefined) return held.from === from ? held.answer : Promise.resolve(err('unreadable'));
    const wait = Math.min(10_000, expiresAt === undefined ? 10_000 : expiresAt - deps.clock.nowMs());
    if (wait <= 0) return Promise.resolve(err('unreadable'));
    const answer = Promise.withResolvers<ReadResult>();
    const mine: Reading = { answer: answer.promise, from };
    reads.set(target, mine);
    let done = false;
    let cancelTimer: Cancel | undefined;
    const operation = { file: target, cancel: (failure: 'missing' | 'unreadable') => finish(err(failure)) };
    const finish = (result: Awaited<ReturnType<TranscriptFiles['read']>>): void => {
      if (done) return;
      done = true;
      cancelTimer?.();
      pending.delete(operation);
      answer.resolve(result);
    };
    const complete = (result: ReadResult): void => {
      // Only actual I/O completion frees a slot. A deadline answers the tap but cannot launch another read
      // behind the unanswered one; a superseded source's late cleanup cannot clear its replacement's slot.
      if (reads.get(target) === mine) reads.delete(target);
      finish(result);
    };
    pending.add(operation);
    cancelTimer = deps.clock.after(milliseconds(wait), () => finish(err('unreadable')));
    // The adapter owns and closes its descriptors even when this deadline has already answered the tap.
    void Promise.resolve()
      .then(() => deps.files.read(target, from, max))
      .then(complete, () => complete(err('unreadable')));
    return answer.promise;
  };

  const pass = async (): Promise<void> => {
    const target = file;
    let chunk = READ_CHUNK_BYTES;
    /** Reads in a row that returned only the lead-in although the file reported more. EVERY read carries the lead-in and verifies it in that same read: nothing past a saved offset is consumed unverified. */
    let shortLead = 0;
    /** The pass already read once: with nothing left to read below the bound, only the FIRST read still looks at the saved offset. */
    let started = false;
    while (!stopped) {
      await bound?.ready;
      const from = fromHere ?? deps.runtime.position(target);
      const end = bound?.end;
      // A saved offset is trusted only while the last line before it is the one that was read: it is read again, with the data,
      // and compared with the digest SAVED WITH the offset (in the same record), so it holds across a switch and a restart.
      // An offset above 0 with no saved digest is not trusted at all.
      const saved = from > 0 && from === deps.runtime.position(target) ? deps.runtime.proof(target) : undefined;
      const unproved = from > 0 && from === deps.runtime.position(target) && saved === undefined;
      const back = saved !== undefined && saved.length <= from ? saved.length : 0;
      if (end !== undefined && from >= end && (started || (back === 0 && !unproved))) {
        state = 'idle';
        return;
      }
      started = true;
      const resultRead = await read(
        target,
        from - back,
        back + Math.max(0, end === undefined ? chunk : Math.min(chunk, end - from)),
      );
      if (deps.turn !== undefined && resultRead.ok && resultRead.value.bytes.length > back) {
        await deps.turn();
        if (stopped) return;
      }
      await bound?.ready;
      if (!resultRead.ok) {
        state = resultRead.error === 'missing' ? 'missing' : 'stuck';
        return;
      }
      const identity = resultRead.value.sourceId ?? `i:${resultRead.value.identity}`;
      const position = deps.runtime.position(target, identity);
      if ((seen !== undefined && seen !== identity) || (fromHere === undefined && position !== from)) {
        if (seen !== undefined && seen !== identity) generation += 1;
        fromHere = seen !== undefined && seen !== identity ? 0 : position;
        skipping = false;
        seen = identity;
        continue;
      }
      seen = identity;
      if (resultRead.value.size < from) {
        // Truncated below what was read: another generation of the file, read again from its start. What was written past the
        // offset and never read is gone with it: said out loud, and the drain that found it certifies nothing.
        generation += 1;
        skipping = false;
        if (from > 0 && from === deps.runtime.position(target)) {
          rebuilt = true;
          if (!(await giveUp(true))) {
            state = 'waiting';
            return;
          }
        }
        fromHere = 0;
        continue;
      }
      if (
        unproved ||
        (saved !== undefined && !(back > 0 && matchesProof(resultRead.value.bytes.subarray(0, back), saved)))
      ) {
        // Written over in place and grown back to the saved offset (the same file by identity, other bytes), or an offset with no
        // proof to hold it to: a new generation, said out loud, read again from the start; the drain that found it certifies nothing.
        generation += 1;
        rebuilt = true;
        skipping = false;
        if (!(await giveUp())) {
          state = 'waiting';
          return;
        }
        fromHere = 0;
        continue;
      }
      const data = resultRead.value.bytes.subarray(back);
      if (back > 0 && data.length === 0 && resultRead.value.size > from) {
        // A short read: only the lead-in came back although the file reported MORE than the saved offset. The file was cut below the
        // size it reported (a reader answers short after a cut while it still reports the size from before): that is truncation
        // evidence, recorded once for this pass: a new generation, the loss said out loud, and nothing certified by the pass. The read
        // is then repeated WITH the lead-in, so nothing past the saved offset is consumed unverified; the retry may read on, but it
        // can never clear this evidence. A second such answer ends the pass: the next pass reads on.
        shortLead += 1;
        if (shortLead === 1) {
          generation += 1;
          rebuilt = true;
          skipping = false;
          if (!(await giveUp())) {
            state = 'waiting';
            return;
          }
        }
        if (shortLead > 1) {
          state = 'idle';
          return;
        }
        continue;
      }
      shortLead = 0;
      // A read already in flight when follow began is still the old file's read. Cap it to that switch's EOF.
      const ceiling = bound?.end;
      let bytes = ceiling === undefined ? data : data.subarray(0, Math.max(0, ceiling - from));
      if (bytes.length === 0) {
        state = 'idle';
        return;
      }
      const discard = skipping || (fromHere === undefined && deps.runtime.skipping(target, identity));
      if (discard) {
        const newline = bytes.indexOf(10);
        if (newline >= 0) bytes = bytes.subarray(0, newline + 1);
      }
      const before = deps.runtime.position(target);
      const result = await deps.runtime.ingest({
        input: {
          source: 'transcript',
          bytes,
          from,
          file: target,
          identity,
          ...(discard ? { lost: { why: 'line-too-large' as const, bytes: bytes.length } } : {}),
        },
      });
      deps.onIngest();
      if (result.ok || deps.runtime.position(target) !== before) fromHere = undefined;
      if (!result.ok) {
        state = failed(result.error);
        return;
      }
      // Growing reads can assemble a valid line before its first whole-line checkpoint. Only a new extent
      // renews that idle budget: retrying the same prefix cannot keep a stalled drain alive.
      const inspectedEnd = from + bytes.length;
      if (bound !== undefined && (result.value.offset > from || inspectedEnd > inspectedThrough)) {
        inspectedThrough = Math.max(inspectedThrough, inspectedEnd);
        progress += 1;
        expiresAt = deps.clock.nowMs() + 30_000;
      }
      if (discard) {
        if (result.value.offset <= from) {
          state = 'stuck';
          return;
        }
        skipping = bytes.at(-1) !== 10;
        chunk = READ_CHUNK_BYTES;
        continue;
      }
      if (result.value.offset === from) {
        if (bytes.length < chunk || (ceiling !== undefined && from + bytes.length >= ceiling)) {
          state = 'idle';
          return;
        }
        if (chunk >= MAX_LINE_BYTES) {
          skipping = true;
          chunk = READ_CHUNK_BYTES;
          continue;
        }
        chunk *= 2;
      }
    }
  };
  function poke(): void {
    if (parked) woken = true;
    else start();
  }
  function start(): void {
    if (stopped) return;
    if (running !== undefined) {
      again = true;
      return;
    }
    if (dataReads.has(file)) return;
    running = (async () => {
      do {
        again = false;
        await pass();
      } while (again && !stopped);
    })().finally(() => {
      running = undefined;
    });
  }
  const idle = async (): Promise<void> => {
    while (running !== undefined) await running;
  };
  const drain = (): Promise<DrainResult> => {
    if (draining !== undefined) return draining;
    inspectedThrough = 0;
    expiresAt = deps.clock.nowMs() + 30_000;
    draining = (async (): Promise<DrainResult> => {
      const target = file;
      drainedSource = undefined;
      rebuilt = false;
      let missing = false;
      let complete = false;
      let fixed: TranscriptRead | undefined;
      for (let attempt = 0; attempt < 3 && !stopped; attempt += 1) {
        const before = progress;
        const gate = Promise.withResolvers<void>();
        bound = { ready: gate.promise };
        const snapshot = fixed === undefined ? await read(target, 0, 0) : { ok: true as const, value: fixed };
        if (snapshot.ok && fixed === undefined) {
          fixed = snapshot.value;
          const identity = fixed.sourceId ?? `i:${fixed.identity}`;
          const saved = deps.runtime.position(target, identity);
          if ((seen !== undefined && seen !== identity) || fixed.size < saved) generation += 1;
          fromHere = fixed.size < saved ? 0 : saved;
          seen = identity;
          if (fixed.size < saved) {
            // Truncated below the saved offset: whatever was written past it and never read is gone. Said out loud; this drain certifies nothing.
            rebuilt = true;
            if (!(await giveUp(true))) {
              gate.resolve();
              return { state: 'refused' };
            }
          }
          skipping = fromHere === saved && deps.runtime.skipping(target, identity);
        }
        bound.end = snapshot.ok ? snapshot.value.size : deps.runtime.position(target);
        gate.resolve();
        if (!snapshot.ok) {
          if (snapshot.error === 'missing') {
            for (const operation of pending) if (operation.file === target) operation.cancel('missing');
            missing = true;
            break;
          }
        } else {
          start();
          await idle();
          if (state === 'idle' || state === 'missing') {
            missing = state === 'missing';
            // Read to the end means: the file the snapshot saw, to the snapshot's size, and not inside a line still being set aside.
            complete =
              state === 'idle' &&
              !rebuilt &&
              fixed !== undefined &&
              seen === (fixed.sourceId ?? `i:${fixed.identity}`) &&
              deps.runtime.position(target, seen) >= fixed.size &&
              !skipping &&
              !deps.runtime.skipping(target, seen);
            break;
          }
          if (state === 'waiting') return { state: 'refused' };
        }
        if (progress !== before) attempt = -1;
        // A broken old file gets three attempts, each giving the loop a turn, never an unbounded drain.
        await deps.clock.sleep(milliseconds(0));
      }
      await idle();
      if (stopped) return { state: 'refused' };
      // The proof of WHICH file was read to its end: only a complete drain, only a source the reader proved (its birth time known).
      drainedSource =
        complete && fixed?.sourceId !== undefined && RECORD_IDENTITY.test(fixed.sourceId) ? fixed.sourceId : undefined;
      return { state: complete ? 'complete' : 'incomplete', ...(missing ? { missing: true as const } : {}) };
    })().finally(() => {
      draining = undefined;
      bound = undefined;
      expiresAt = undefined;
    });
    return draining;
  };
  /** The unread suffix of the file is given up, out loud. */
  const giveUp = async (restart = false): Promise<boolean> => {
    const result = await deps.runtime.ingest({
      input: {
        source: 'transcript',
        file,
        // A file cut below its offset starts over: the offset is where its new generation is read from, not where the old one ended.
        from: restart ? 0 : deps.runtime.position(file),
        bytes: new Uint8Array(),
        lost: { why: 'source-unreadable' },
        ...(seen === undefined ? {} : { identity: seen }),
      },
    });
    deps.onIngest();
    return result.ok;
  };
  const retire = async (unsettled = false): Promise<boolean> => {
    const drained = await drain();
    if (drained.state === 'refused' || stopped) return false;
    // A file that was named and never had a byte loses nothing, unless its producer was not said to be done: it may write after this.
    if (drained.missing === true && deps.runtime.position(file) === 0 && !unsettled) return true;
    // A producer that was not said to be done may write after this read: that is said, never silence.
    if (drained.state === 'complete' && !unsettled) return true;
    return await giveUp();
  };
  const follow = async (next: string, unsettled = false): Promise<boolean> => {
    // No switch queue: the host serializes attaches. A concurrent retry joins only the same requested switch.
    if (changing !== undefined) return next === nextFile ? changing : false;
    if (next === file) return true;
    nextFile = next;
    parked = true;
    changing = (async () => {
      const drained = await drain();
      if (drained.state === 'refused' || stopped) return false;
      // Only a switch abandons an unread suffix. Detach preserves the cursor to resume that same file later.
      // A file that was read and is gone took its unread rest with it: the same gap. One never read lost nothing.
      const lost =
        drained.missing === true
          ? deps.runtime.position(file) > 0 || unsettled
          : drained.state === 'incomplete' || unsettled;
      if (lost && !(await giveUp())) return false;
      if (!(await deps.runtime.select(next)).ok) return false;
      unwatch();
      file = next;
      generation += 1;
      fromHere = undefined;
      seen = undefined;
      skipping = false;
      state = 'idle';
      unwatch = deps.files.watch(file, () => poke());
      woken = true;
      return true;
    })().finally(() => {
      changing = undefined;
      nextFile = undefined;
      parked = false;
      // The new file's first read, or a wake of the old one that waited while a switch was tried and refused.
      if (woken) start();
      woken = false;
    });
    return changing;
  };
  return {
    poke,
    follow,
    drain: async () => (await drain()).state === 'complete',
    drainedSource: () => drainedSource,
    generation: () => generation,
    retire,
    state: () => state,
    settled: async () => {
      await changing;
      await draining;
      await idle();
    },
    stop: () => {
      stopped = true;
      unwatch();
    },
  };
}
