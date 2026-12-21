/**
 * Which harness process wrote a row of a ferret's transcript, proved and never guessed.
 *
 * A transcript line names no process, and the process that is current when a row is READ is not the one that wrote it (a resume,
 * a replaced pane and a late read all cross processes). So the only claim made here is a bracket of two identical identity reads
 * around the log's own versions:
 *
 *   read id (P) · fence A · … · fence B · read id (P)
 *
 * A FENCE is the Tail host reading the transcript to its current end and answering the log head: every row at or below it was
 * written before the fence, every row above it after. When the identity read before A and the identity read after B are the SAME
 * process (handle, pid and start time: a replaced process never comes back), that process ran, alone, through the whole of
 * (A, B], so each transcript row with a version in it was written by it. A span is also BOUND to what was read: both fences must name
 * the same ATTACHMENT (the host starts another at every attach), the same proved SOURCE (the 16 hex of the file the fence read
 * to its end) and the same SOURCE GENERATION (the host's tap counts every change of the file it follows, a file that went away and
 * came back at one path included, and a saved offset whose preceding bytes no longer match), and only a row whose own `source.identity` is that source is in it. A fence that has no proved source, or an attach or
 * a switch of file between the two fences, closes the span: history imported from another file at higher versions (a later attach of
 * a transcript nobody had read) is never inside an earlier span, and proof reopens only with fresh fences after the change. Rows at or below the first fence, rows above the last, and
 * any span where an identity could not be read or differed, are NOT attributed: `undefined` means "not proved", never "no process".
 *
 * What it rests on, said once: one harness process writes a ferret's transcript at a time, and the identity is only as good as the
 * runner's own. Spans are held in memory (a restart loses them: later rows are attributed again after the next brackets), a new log
 * epoch clears them, and the oldest are dropped past {@link MAX_SPANS}. There is no timer: a consumer asks (`observe`) when it
 * needs the proof.
 */
import type { TailRecord, TailVersion } from '../../contract/index.ts';

/** The most spans kept for one ferret; the oldest go first. Adjacent spans of one process are merged before this bites. */
export const MAX_SPANS = 256;

/** A fence's answer: the log head after a complete read to the file's end (`null`: the log holds no row yet). */
export interface FenceAnswer {
  readonly head: TailVersion | null;
  /** The 16 hex source of the file the fence read to its end; absent when the reader had no proof of which file it was (no span can start or end there). */
  readonly source?: string;
  /** Which attachment of the ferret the fence was taken on: two fences with the same value saw no attach in between. */
  readonly attachment: string;
  /**
   * The SOURCE GENERATION of the followed file at the fence: it changes on EVERY change of what the tap follows that it observes
   * (another file at the path, a switch A -> B -> A at one path, a file written over or truncated), so two fences with the same
   * value saw one uninterrupted reading of one file, and anything ingested between them was ingested from it.
   */
  readonly generation: number;
}

export interface ProcessSpansDeps {
  /** The process that runs the ferret's harness now (`FerretHarness.processIdentity`); `undefined` when it cannot be read. */
  readonly identify: (ferret: string) => Promise<string | undefined>;
  /** The Tail host's fence for the ferret; `undefined` when it was refused or could not be asked (the file was not read to its end). */
  readonly fence: (ferret: string) => Promise<FenceAnswer | undefined>;
}

export interface ProcessSpans {
  /**
   * One bracket step: read the identity, take a fence, read the identity again. `true` when both reads named the same process and
   * the fence answered (the step may have confirmed a span or opened one); `false` when nothing could be proved this time. Callers
   * that arrive while a step runs share ONE further step that starts after they asked, so what they asked about is behind its fence.
   */
  observe(ferret: string): Promise<boolean>;
  /** The process proved to have written this transcript row, or `undefined`. Only a row read from a transcript file can be asked about. */
  processOf(ferret: string, record: Pick<TailRecord, 'version' | 'source'>): string | undefined;
  /** The ferret is gone: its spans go with it. */
  forget(ferret: string): void;
}

/** A confirmed span: `after` is exclusive (`null`: the start of the log), `through` inclusive; both of one epoch. */
interface Span {
  readonly source: string;
  readonly attachment: string;
  readonly generation: number;
  readonly process: string;
  readonly epoch: number;
  readonly after: number;
  readonly through: number;
}

/** What a step has seen so far: the process read BEFORE the fence at `at`. */
interface Open {
  readonly source: string;
  readonly attachment: string;
  readonly generation: number;
  readonly process: string;
  /** The fence's head; `null` when the log was still empty (every row of the next epoch the log reports is after it). */
  readonly at: TailVersion | null;
}

interface Lane {
  spans: Span[];
  open?: Open;
  running?: Promise<boolean>;
  /** The one step that follows the running one, shared by everyone who asked meanwhile. */
  queued?: Promise<boolean>;
}

export function createProcessSpans(deps: ProcessSpansDeps): ProcessSpans {
  const lanes = new Map<string, Lane>();
  const laneOf = (ferret: string): Lane => {
    const held = lanes.get(ferret);
    if (held !== undefined) return held;
    const made: Lane = { spans: [] };
    lanes.set(ferret, made);
    return made;
  };

  const confirm = (
    lane: Lane,
    open: Open,
    process: string,
    through: TailVersion,
    source: string,
    attachment: string,
    generation: number,
  ): void => {
    // Another file, another attachment or another generation of the source between the two fences: what was imported in between
    // (history of a file that came back, a rewritten file read again) is nobody's to claim.
    if (open.source !== source || open.attachment !== attachment || open.generation !== generation) return;
    // A rebuilt log makes every earlier version mean something else: nothing carries over, the new epoch starts again from this fence.
    if (open.at !== null && open.at.epoch !== through.epoch) {
      lane.spans = [];
      return;
    }
    const after = open.at === null ? 0 : open.at.seq;
    if (through.seq <= after) return;
    const last = lane.spans.at(-1);
    if (
      last?.process === process &&
      last.source === source &&
      last.attachment === attachment &&
      last.generation === generation &&
      last.epoch === through.epoch &&
      last.through === after
    ) {
      lane.spans[lane.spans.length - 1] = { ...last, through: through.seq };
      return;
    }
    lane.spans.push({ process, source, attachment, generation, epoch: through.epoch, after, through: through.seq });
    if (lane.spans.length > MAX_SPANS) lane.spans.splice(0, lane.spans.length - MAX_SPANS);
  };

  /** A read that throws is a read that proved nothing. */
  const safely = async <T>(read: () => Promise<T | undefined>): Promise<T | undefined> => {
    try {
      return await read();
    } catch {
      return undefined;
    }
  };

  const step = async (ferret: string, lane: Lane): Promise<boolean> => {
    const before = await safely(() => deps.identify(ferret));
    if (before === undefined) {
      lane.open = undefined;
      return false;
    }
    const fenced = await safely(() => deps.fence(ferret));
    if (fenced === undefined) {
      // No new fence: what is open stays open only while the process is still the one it was opened for.
      if (lane.open !== undefined && lane.open.process !== before) lane.open = undefined;
      return false;
    }
    const after = await safely(() => deps.identify(ferret));
    if (after !== before) {
      lane.open = undefined;
      return false;
    }
    const { source, attachment, generation } = fenced;
    if (source === undefined) {
      // The head is real but not bound to a file the rows can name: nothing may start or end at it.
      lane.open = undefined;
      return false;
    }
    const open = lane.open;
    if (open !== undefined && open.process === before && fenced.head !== null)
      confirm(lane, open, before, fenced.head, source, attachment, generation);
    // Whatever was open is now confirmed, or could not be: the next span starts at this fence for this process.
    const stillOpen =
      fenced.head === null &&
      open?.process === before &&
      open.source === source &&
      open.attachment === attachment &&
      open.generation === generation;
    lane.open = stillOpen ? open : { process: before, source, attachment, generation, at: fenced.head };
    return true;
  };

  const run = (ferret: string, lane: Lane): Promise<boolean> => {
    const mine = step(ferret, lane).finally(() => {
      if (lane.running === mine) lane.running = undefined;
    });
    lane.running = mine;
    return mine;
  };

  return {
    observe: ferret => {
      const lane = laneOf(ferret);
      if (lane.running === undefined) return run(ferret, lane);
      // A step already in flight took its fence before this call: it may not cover what the caller saw. One more, after it, shared.
      if (lane.queued === undefined) {
        const waiting = lane.running;
        const queued = waiting
          .catch(() => false)
          .then(() => {
            lane.queued = undefined;
            return run(ferret, lane);
          });
        lane.queued = queued;
      }
      return lane.queued;
    },
    processOf: (ferret, record) => {
      if (record.source?.via !== 'transcript' || record.source.identity === undefined) return undefined;
      const lane = lanes.get(ferret);
      if (lane === undefined) return undefined;
      const { epoch, seq } = record.version;
      for (let n = lane.spans.length - 1; n >= 0; n -= 1) {
        const span = lane.spans[n] as Span;
        if (span.epoch === epoch && span.source === record.source.identity && seq > span.after && seq <= span.through)
          return span.process;
      }
      return undefined;
    },
    forget: ferret => {
      lanes.delete(ferret);
    },
  };
}
