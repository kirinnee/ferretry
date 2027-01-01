import type { MachineHold } from '@ferretry/kernel/contract';
import type { FerretId, FerretRecord, FerretWaiting, LaunchOrigin, StartRequest } from '../../../contract/index.ts';
import type { QueuedStart, QueueWaitingFor } from '../../../contract/state/start-queue.state.ts';
import { lineSentence } from '../../../contract/start-line-words.ts';
import type { StartAdmission } from './start-admission.ts';

/** The most starts that may wait on one machine; one more is refused as it is today (nobody waits without a bound). */
export const START_LINE_MAX = 200;

/** What each wait is for, in a person's words (`waits for memory, 2 ahead of it, starts by itself`). */
const WAITING_FOR_WORDS: Readonly<Record<QueueWaitingFor, string>> = {
  memory: 'memory',
  disk: 'disk space',
  load: 'the machine to be less busy',
  daemon: 'Ferretry to free its memory',
  delay: 'the machine to catch up',
};

/**
 * Why a ferret in the line has not started, said to whoever sends it a message (`waitNote`): the true reason, which the
 * machine's own hold names, and that it starts by itself. No id, path or number: it is shown as a sentence to a sender.
 */
const START_WAIT_NOTES: Readonly<Record<QueueWaitingFor, string>> = {
  memory:
    'it has not started yet: it waits because this computer is low on memory, and starts by itself when memory is free',
  disk: 'it has not started yet: it waits because this computer is low on disk space, and starts by itself when space is free',
  load: 'it has not started yet: it waits because this computer is overloaded, and starts by itself when the load falls',
  daemon:
    'it has not started yet: it waits because Ferretry is using a lot of memory, and starts by itself when it has freed some',
  delay: 'it has not started yet: it waits because this computer is catching up, and starts by itself when it has',
};

/** The sentence a sender is told for a start that waits for `waitingFor` (the one place these words live). */
export const startNoteWords = (waitingFor: QueueWaitingFor): string => START_WAIT_NOTES[waitingFor];

/** What a start waits for, in a person's words (the one place the words live). */
export const waitingForWords = (waitingFor: QueueWaitingFor): string => WAITING_FOR_WORDS[waitingFor];

/**
 * The words a queued ferret shows everywhere: what it waits for, where it stands and that it starts by itself. They speak
 * ABOUT the ferret (its lead reads them), and the one source of their shape is `contract/start-line-words.ts`. Pure.
 */
export function lineWords(waitingFor: QueueWaitingFor, ahead: number): string {
  return lineSentence(WAITING_FOR_WORDS[waitingFor], ahead);
}

/** What the machine's own hold says a start waits for (the hold's reason, no new measuring); `undefined`: it is not holding. */
export function waitingForOf(hold: MachineHold | undefined): QueueWaitingFor | undefined {
  if (hold?.holdStarts !== true) return undefined;
  switch (hold.reason) {
    case 'disk':
      return 'disk';
    case 'memory':
      return 'memory';
    case 'daemon-memory':
      return 'daemon';
    case 'load':
      return 'load';
    case 'delay':
      return 'delay';
    default:
      return undefined;
  }
}

/** What the line needs from outside: the queue file, the words a summary shows, the clock. */
export interface StartLinePorts {
  readonly save: (ferret: FerretId, queued: QueuedStart) => Promise<void>;
  readonly read: (ferret: FerretId) => Promise<QueuedStart | undefined>;
  readonly remove: (ferret: FerretId) => Promise<void>;
  /** Shows (or, with `undefined`, clears) the words in the ferret's summary; never a declared wait. */
  readonly show: (ferret: FerretId, waiting: FerretWaiting | undefined) => void;
  readonly now: () => string;
  /** Told when a waiting ferret is taken out of the line by a stop (not by its own start): who it was and what it waited for. */
  readonly cancelled?: (ferret: FerretId, left: LeftLine) => void;
  readonly max?: number;
}

interface Waiting {
  readonly id: FerretId;
  readonly since: string;
  readonly waitingFor: QueueWaitingFor;
  parent?: FerretId;
}

/** A started or stopped ferret leaving the line, as the caller needs it (the asker to tell, how long it waited). */
export interface LeftLine {
  readonly since: string;
  readonly waitingFor: QueueWaitingFor;
  readonly parent?: FerretId;
}

/**
 * THE START LINE: ferrets whose start waited for the machine, first come first served. The order and the words live here;
 * the whole request of each lives in its own `start-queue.json`, so the line survives a restart and holds no brief in
 * memory. Plain state behind constructor-injected ports; it measures nothing and starts nothing (the job that owns the tick
 * reads the machine's hold and calls the service).
 */
export class StartLine {
  private readonly order: Waiting[] = [];
  /** Released starts still owned by this line until finish; true means a stop cancelled their decision words. */
  private readonly releasing = new Map<FerretId, boolean>();
  private readonly max: number;

  constructor(private readonly ports: StartLinePorts) {
    this.max = ports.max ?? START_LINE_MAX;
  }

  size(): number {
    return this.order.length;
  }

  has(ferret: FerretId): boolean {
    return this.releasing.has(ferret) || this.order.some(each => each.id === ferret);
  }

  /** Whether one more may wait. */
  admits(): boolean {
    return this.order.length < this.max;
  }

  /** How many are ahead of `ferret` (0: next); `undefined` when it is not waiting. */
  ahead(ferret: FerretId): number | undefined {
    const at = this.order.findIndex(each => each.id === ferret);
    return at < 0 ? undefined : at;
  }

  /** Why `ferret` has not started, for a sender (see {@link startNoteWords}); `undefined` when it is not waiting in the line. */
  noteOf(ferret: FerretId): string | undefined {
    const waiting = this.order.find(each => each.id === ferret);
    return waiting === undefined ? undefined : startNoteWords(waiting.waitingFor);
  }

  /** The oldest waiting ferret: the next one the machine may take. */
  next(): FerretId | undefined {
    return this.order[0]?.id;
  }

  /** The waiting ferrets of a lead, oldest first. */
  ofLead(lead: FerretId): readonly FerretId[] {
    return this.order.filter(each => each.parent === lead).map(each => each.id);
  }

  /** Every waiting ferret, oldest first, with when it began to wait (its queue file's `since`) and its lead when it has one. */
  entries(): readonly { readonly id: FerretId; readonly since: string; readonly parent?: FerretId }[] {
    return this.order.map(each => ({
      id: each.id,
      since: each.since,
      ...(each.parent === undefined ? {} : { parent: each.parent }),
    }));
  }

  /** Every waiting ferret that has a lead, oldest first (the sweep that stops those whose lead is gone). */
  led(): readonly { readonly id: FerretId; readonly parent: FerretId }[] {
    return this.order.flatMap(each => (each.parent === undefined ? [] : [{ id: each.id, parent: each.parent }]));
  }

  /** What the status line says: how many wait and since when. */
  summary(): { readonly count: number; readonly since?: string; readonly waitingFor?: QueueWaitingFor } {
    const first = this.order[0];
    return first === undefined
      ? { count: 0 }
      : { count: this.order.length, since: first.since, waitingFor: first.waitingFor };
  }

  /** Puts a start at the back of the line: its request is on disk first, then it counts and shows its words. */
  async hold(ferret: FerretId, queued: QueuedStart): Promise<void> {
    await this.ports.save(ferret, queued);
    this.order.push({
      id: ferret,
      since: queued.since,
      waitingFor: queued.waitingFor,
      ...(queued.request.parent === undefined ? {} : { parent: queued.request.parent }),
    });
    this.reshow(ferret);
  }

  /**
   * Gives a waiting start another lead: on disk first, then here. Its place, its age and its words stay as they are. `false`: it does
   * not wait any more, or its request cannot be read, and nothing was written.
   */
  async leadBy(ferret: FerretId, lead: FerretId): Promise<boolean> {
    const queued = await this.queued(ferret);
    const waiting = this.order.find(each => each.id === ferret);
    if (queued === undefined || waiting === undefined) return false;
    await this.ports.save(ferret, { ...queued, request: { ...queued.request, parent: lead } });
    waiting.parent = lead;
    return true;
  }

  /**
   * Rebuilds the line after a restart from the queue files of the given ferrets, oldest first (ties by id). A file that
   * cannot be read is not in the line (the caller stops that ferret). Releases nothing. Answers the ferrets it took in.
   */
  async rebuild(
    candidates: readonly FerretId[],
  ): Promise<{ readonly took: readonly FerretId[]; readonly unreadable: readonly FerretId[] }> {
    const found: { readonly ferret: FerretId; readonly queued: QueuedStart }[] = [];
    const unreadable: FerretId[] = [];
    for (const ferret of candidates) {
      if (this.has(ferret)) continue;
      let queued: QueuedStart | undefined;
      try {
        queued = await this.ports.read(ferret);
      } catch {
        // A request file that is there but cannot be read: nothing can ever start it, so the caller stops that ferret.
        unreadable.push(ferret);
        continue;
      }
      if (queued !== undefined) found.push({ ferret, queued });
    }
    found.sort((a, b) => a.queued.since.localeCompare(b.queued.since) || a.ferret.localeCompare(b.ferret));
    const took: FerretId[] = [];
    // A start that queued while the files were being read is already in: it is never added twice.
    for (const { ferret, queued } of found) {
      if (this.has(ferret)) continue;
      took.push(ferret);
      this.order.push({
        id: ferret,
        since: queued.since,
        waitingFor: queued.waitingFor,
        ...(queued.request.parent === undefined ? {} : { parent: queued.request.parent }),
      });
    }
    // The WHOLE line is in order of when each started waiting (a start that queued before the first look sits among the restored ones).
    // (a stable sort by time alone: two starts in the same instant keep the order they came in)
    this.order.sort((a, b) => a.since.localeCompare(b.since));
    for (const each of this.order) this.reshow(each.id);
    return { took, unreadable };
  }

  /** The stored request of a waiting ferret (read from its file; `undefined` when it cannot be read). */
  async queued(ferret: FerretId): Promise<QueuedStart | undefined> {
    return await this.ports.read(ferret).catch(() => undefined);
  }

  /**
   * Takes a ferret out of the line for its start (or its cancel): out of the order at once, so no second tick can take it,
   * and its words are cleared. Its file stays until {@link finish}, so a crash while it starts leaves it in the line.
   */
  leave(ferret: FerretId): LeftLine | undefined {
    const at = this.order.findIndex(each => each.id === ferret);
    if (at < 0) return undefined;
    const left = this.order.splice(at, 1)[0] as Waiting;
    this.ports.show(ferret, undefined);
    this.reshowFrom(at);
    return {
      since: left.since,
      waitingFor: left.waitingFor,
      ...(left.parent === undefined ? {} : { parent: left.parent }),
    };
  }

  /** Claims a release until finish, so request-id recovery and the interrupted-start pass cannot launch it independently. */
  release(ferret: FerretId): LeftLine | undefined {
    const left = this.leave(ferret);
    if (left !== undefined) this.releasing.set(ferret, false);
    return left;
  }

  /** A stop takes a waiting ferret out of the line, or clears an in-flight release's words at once and prevents their return. */
  cancel(ferret: FerretId): LeftLine | undefined {
    const left = this.leave(ferret);
    if (left !== undefined) this.ports.cancelled?.(ferret, left);
    else if (this.releasing.has(ferret)) {
      this.releasing.set(ferret, true);
      this.ports.show(ferret, undefined);
    }
    return left;
  }

  /**
   * A released start's re-decision: its existing queue words identify it to admission takers ONLY during the decision.
   * It is already out of the order and count; every answer or throw clears the words before the launch can begin.
   */
  async deciding<T>(ferret: FerretId, left: LeftLine, decide: () => Promise<T>): Promise<T> {
    try {
      if (this.releasing.get(ferret) === false)
        this.ports.show(ferret, {
          since: left.since as FerretWaiting['since'],
          condition: lineWords(left.waitingFor, 0),
        });
      return await decide();
    } finally {
      this.ports.show(ferret, undefined);
    }
  }

  /** The start (or cancel) is over: the file goes. */
  async finish(ferret: FerretId): Promise<void> {
    this.releasing.delete(ferret);
    await this.ports.remove(ferret).catch(() => undefined);
  }

  private reshowFrom(index: number): void {
    for (let at = index; at < this.order.length; at += 1) {
      const waiting = this.order[at];
      if (waiting !== undefined) this.reshow(waiting.id);
    }
  }

  private reshow(ferret: FerretId): void {
    const at = this.order.findIndex(each => each.id === ferret);
    const waiting = this.order[at];
    if (waiting === undefined) return;
    this.ports.show(ferret, {
      since: waiting.since as FerretWaiting['since'],
      condition: lineWords(waiting.waitingFor, at),
    });
  }
}

/** What a start asked of the machine's line: waits only when an agent's own start was held by the machine's own hold. Pure. */
export function queueableFor(
  request: StartRequest,
  origin: LaunchOrigin,
  admission: StartAdmission,
  replay: boolean,
  line: Pick<StartLine, 'admits' | 'summary'> | undefined,
  hold: (() => MachineHold | undefined) | undefined,
): QueueWaitingFor | undefined {
  if (line === undefined || !line.admits()) return undefined;
  // Housekeeping (the Warden, a loop, the board) and a person's own start keep today's answers; only an agent's helper waits.
  if (origin.kind !== 'agent' || (request.by !== 'ferret' && request.by !== 'pack')) return undefined;
  if (request.relocated !== undefined || request.conversationSource !== undefined || request.machine !== undefined)
    return undefined;
  if (admission.linked !== undefined || replay) return undefined;
  let held: QueueWaitingFor | undefined;
  try {
    held = waitingForOf(hold?.());
  } catch {
    held = undefined;
  }
  // First come, first served: while anyone waits, a new start waits behind them even if the machine has room this second
  // (the line, not the new start, takes the room), and says what the head of the line waits for.
  return held ?? line.summary().waitingFor;
}

/** What a waiting start keeps of its request: the part a start that can wait carries, and who asked. Pure. */
export function queuedOf(
  name: string,
  request: StartRequest,
  origin: LaunchOrigin,
  admission: StartAdmission,
  waitingFor: QueueWaitingFor,
  now: string,
  notice: string | undefined,
): QueuedStart {
  const { machine: _machine, relocated: _relocated, conversationSource: _source, detach: _detach, ...kept } = request;
  return {
    since: now as QueuedStart['since'],
    waitingFor,
    name,
    origin,
    request: kept as QueuedStart['request'],
    ...(notice === undefined ? {} : { notice }),
    ...(admission.notInWardenTree === true ? { notInWardenTree: true as const } : {}),
  };
}

/** The selection a queued decision admitted, not a snapshot of a runtime's published launch facts. */
export type QueuedLaunchIdentity = Pick<FerretRecord, 'harness' | 'runtime' | 'login'>;

/** A runtime repoint may change a waiting record: a decision can launch only the identity it checked. */
export const sameLaunchIdentity = (left: QueuedLaunchIdentity, right: QueuedLaunchIdentity): boolean =>
  left.harness === right.harness && left.runtime === right.runtime && left.login === right.login;

/** The request a release runs, on the canonical runtime/harness/login already admitted in its record, never a new default. */
export function requestOf(queued: QueuedStart, record?: QueuedLaunchIdentity): StartRequest {
  const request = queued.request as unknown as StartRequest;
  if (record === undefined) return request;
  const { harness: _harness, runtime: _runtime, login: _login, ...kept } = request;
  return {
    ...kept,
    harness: record.harness,
    ...(record.runtime === undefined ? {} : { runtime: record.runtime }),
    ...(record.login === undefined ? {} : { login: record.login }),
  };
}
