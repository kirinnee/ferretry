import type { HeldDetach, HeldPipe } from '@ferretry/plugin-terminals/contract';
import { type Duration, err, ok, type Result } from '@ferretry/std';
import {
  type AcpRecord,
  type AcpRun,
  type AgentFrame,
  MAX_PENDING_REQUESTS,
  type RunJournal,
} from '../../contract/index.ts';
import {
  decodeFrame,
  encodeError,
  encodeNotification,
  encodeRequest,
  encodeResult,
  type FrameFault,
  kindOf,
} from '../lib/codec.ts';
import type { AgentPeer, ChildEvents, Deadlines, RpcFailure } from './child.ts';

/** One daemon life owns the numbers `life * LIFE_SIZE + 1` and up as its JSON-RPC ids: an answer below it is an earlier life's. */
export const LIFE_SIZE = 1_000_000;

/** A request of ours: the agent's answer, or why there is none. */
type Answer = Result<unknown, RpcFailure>;

interface Pending {
  readonly resolve: (result: Answer) => void;
  readonly cancel: () => void;
  readonly settled?: (result: Answer) => void;
}

/**
 * THE STEPS OF ONE HELD RUN. One line of the agent, or one act of ours, is one step: its records and the change of the run it
 * makes are gathered here and go into the journal as ONE commit, in order, one commit at a time. Before the journal exists (the
 * handshake) the records only wait: nothing of a held run is ever appended to the chat file any other way, so the length the
 * journal vouches for is always the length the file has.
 *
 * Whatever is added outside a step is committed by the next microtask, so an act of ours needs no call of its own; a step that
 * wants to know it is on the disk calls {@link commit}.
 */
export class RunSteps {
  #journal: RunJournal | undefined;
  #records: AcpRecord[] = [];
  #changes: Array<(run: AcpRun) => AcpRun> = [];
  #tail: Promise<void> = Promise.resolve();
  #scheduled = false;
  #gathering = false;

  constructor(private readonly failed: (error: unknown) => void) {}

  /** The run as it is on the disk now; undefined before the journal is attached. */
  get run(): AcpRun | undefined {
    return this.#journal?.run;
  }

  get journal(): RunJournal | undefined {
    return this.#journal;
  }

  /** The journal exists from here: what waited goes into the first commit. */
  attach(journal: RunJournal): void {
    this.#journal = journal;
    this.#schedule();
  }

  add(records: readonly AcpRecord[]): void {
    if (records.length === 0) return;
    this.#records.push(...records);
    this.#schedule();
  }

  change(change: (run: AcpRun) => AcpRun): void {
    this.#changes.push(change);
    this.#schedule();
  }

  /**
   * While one line of the agent is being handled nothing is committed by itself: its records and the changes it makes only gather,
   * and the end of the line (or a commit the line asks for, with the place in it) is the ONE commit. Off again: what gathered
   * goes in at the next microtask.
   */
  gather(on: boolean): void {
    this.#gathering = on;
    if (!on) this.#schedule();
  }

  /** Everything gathered so far is ONE commit; resolves when it is on the disk. Nothing gathered: waits for the earlier ones. */
  commit(): Promise<void> {
    const journal = this.#journal;
    if (journal === undefined || (this.#records.length === 0 && this.#changes.length === 0)) return this.#tail;
    const records = this.#records;
    const changes = this.#changes;
    this.#records = [];
    this.#changes = [];
    const done = this.#tail.then(() =>
      journal.commit(records, run => changes.reduce((current, change) => change(current), run)),
    );
    this.#tail = done.catch(() => undefined);
    return done;
  }

  /** Every commit made so far is settled (on the disk, or failed). */
  idle(): Promise<void> {
    return this.#tail;
  }

  #schedule(): void {
    if (this.#journal === undefined || this.#scheduled || this.#gathering) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      this.commit().catch(this.failed);
    });
  }
}

/** One line the child said: where it begins and where the next one does, in `out.jsonl`. */
export interface HeldLine {
  readonly start: number;
  readonly end: number;
}

/**
 * ONE HELD AGENT AS A JSON-RPC PEER (the same surface as {@link AgentChild}). The agent's output is read from the holder's file
 * line by line; after each line's events the runner's `after` runs and the next line is read only when it has settled, so the
 * place saved with a step is never ahead of what the chat file holds.
 *
 * Answers to numbers of an earlier daemon life are dropped, except the one the runner expects (the prompt that was open): an
 * unknown number of THIS life still ends the agent.
 */
export class HeldAgentChild implements AgentPeer {
  readonly #pending = new Map<number, Pending>();
  #next: number;
  #ended = false;
  #stopped = false;
  #stopping = false;
  #unanswered = false;
  #after: ((line: HeldLine) => Promise<void>) | undefined;
  #begin: ((line: HeldLine) => void) | undefined;
  /** The line being handled now (read, not yet settled), if any. */
  current: HeldLine | undefined;
  #gate: Promise<void> = Promise.resolve();
  #release: () => void = () => undefined;
  #dispatchedEnd: number;
  stderrBytes = 0;

  constructor(
    private readonly pipe: HeldPipe,
    private readonly events: ChildEvents,
    private readonly clock: Deadlines,
    readonly life: number,
    from: number,
  ) {
    this.#next = life * LIFE_SIZE + 1;
    this.#dispatchedEnd = from;
    void this.#pump();
  }

  get pid(): number {
    return this.pipe.pid;
  }

  get start(): number {
    return this.pipe.start;
  }

  get generation(): string {
    return this.pipe.generation;
  }

  /** Where the next line to read begins: the end of the last one the runner has seen. */
  get readTo(): number {
    return this.#dispatchedEnd;
  }

  /** From here every line is a step: `after` is awaited before the next line is read. */
  steps(after: (line: HeldLine) => Promise<void>, begin?: (line: HeldLine) => void): void {
    this.#after = after;
    this.#begin = begin;
  }

  /** The next line is not read until {@link release}; answers where the first unread line begins. */
  hold(): number {
    this.#gate = new Promise<void>(resolve => {
      this.#release = resolve;
    });
    return this.#dispatchedEnd;
  }

  release(): void {
    this.#release();
  }

  /** The number the next request will carry: the runner saves it before it sends. */
  nextId(): number {
    return this.#next++;
  }

  call(
    method: string,
    params: unknown,
    deadline?: Duration,
    written?: () => void,
    given?: number,
    settled?: (result: Answer) => void,
  ): Promise<Answer> {
    // A call that cannot even be made is settled the same way as one that fails later: the caller's `settled` hears of it.
    const refused = this.#ended
      ? err({ kind: 'exited' as const })
      : this.#pending.size >= MAX_PENDING_REQUESTS
        ? err({ kind: 'busy' as const })
        : undefined;
    if (refused !== undefined) {
      settled?.(refused);
      return Promise.resolve(refused);
    }
    const id = given ?? this.#next++;
    return new Promise(resolve => {
      const cancel =
        deadline === undefined
          ? () => undefined
          : this.clock.after(deadline, () => this.#settle(id, err({ kind: 'timeout' })));
      this.#pending.set(id, { resolve, cancel, ...(settled === undefined ? {} : { settled }) });
      if (this.#write(encodeRequest(id, method, params))) written?.();
      else this.#settle(id, err({ kind: 'exited' }));
    });
  }

  /** Waits for the answer to a request an EARLIER life sent (the prompt that was open); a later life's number is refused. */
  expect(id: number, settled?: (result: Answer) => void): Promise<Answer> {
    if (this.#ended) return Promise.resolve(err({ kind: 'exited' }));
    return new Promise(resolve => {
      this.#pending.set(id, { resolve, cancel: () => undefined, ...(settled === undefined ? {} : { settled }) });
    });
  }

  notify(method: string, params: unknown): void {
    this.#write(encodeNotification(method, params));
  }

  respond(id: string | number, result: unknown): boolean {
    return this.#answered(this.#write(encodeResult(id, result)));
  }

  respondError(id: string | number, code: number, message: string): boolean {
    return this.#answered(this.#write(encodeError(id, code, message)));
  }

  /**
   * An answer that was not written was never given: the reader does not go on past the line that asked (its place stays before it, so
   * the next life reads the question again; an agent that is not being let go of is ended and resumed, never left waiting).
   */
  #answered(written: boolean): boolean {
    if (!written) this.#unanswered = true;
    return written;
  }

  /**
   * Ends exactly this agent (the holder proves pid and start mark and signals the group it leads: TERM, grace, KILL). There is no
   * softer signal over a held pipe; the polite close has been sent by whoever asked for it.
   */
  kill(_signal: 'SIGTERM' | 'SIGKILL'): void {
    if (this.#ended || this.#stopping) return;
    this.#stopping = true;
    // Not proved ended: a second stop tries again (the first answer is not thrown away).
    void this.pipe.stop().then(
      stopped => {
        if (!stopped.ok) this.#stopping = false;
      },
      () => {
        this.#stopping = false;
      },
    );
  }

  /** The holder ended the group at the agent's end already; the rest of the slice is left to the ferret's limits. */
  sweepGroup(): void {
    // nothing: see above
  }

  /** Let go: the agent runs on. Whatever is being written is finished first; `torn` says a line stayed half written. */
  async detach(): Promise<HeldDetach> {
    this.#stopped = true;
    this.#release();
    return await this.pipe.detach();
  }

  /** The disk the output took may be given back up to here (the caller saved the place first). */
  erase(upTo: number): Promise<Result<void, 'beyond-read' | 'failed'>> {
    return this.pipe.erase(upTo);
  }

  #write(line: string): boolean {
    if (this.#ended || this.#stopped) return false;
    try {
      this.pipe.write(line);
      return true;
    } catch {
      return false;
    }
  }

  #settle(id: number, result: Answer): void {
    const pending = this.#pending.get(id);
    if (pending === undefined) return;
    this.#pending.delete(id);
    pending.cancel();
    pending.settled?.(result);
    pending.resolve(result);
  }

  #fault(fault: FrameFault | 'unknown_response'): void {
    this.events.fault(fault);
    this.kill('SIGKILL');
  }

  async #pump(): Promise<void> {
    const decoder = new TextDecoder();
    try {
      for await (const record of this.pipe.records()) {
        if (this.#stopped) return;
        if (record.kind === 'oversize') {
          this.#fault('line_too_long');
          continue;
        }
        await this.#gate;
        if (this.#stopped) return;
        const start = record.offset - record.bytes.byteLength;
        const text = decoder.decode(record.bytes);
        const line: HeldLine = { start, end: record.offset };
        this.current = line;
        this.#begin?.(line);
        let wait: void | Promise<void> = undefined;
        if (text.trim() !== '') {
          const frame = decodeFrame(text);
          if (!frame.ok) this.#fault(frame.error);
          else {
            const handled = this.#dispatch(frame.value);
            if (!handled.known) this.#fault('unknown_response');
            wait = handled.wait;
          }
        }
        // A question of the agent is handled (and its card saved) BEFORE the place moves behind its line: a crash between the two
        // finds the line again and the same card (never a second one), where the other order would lose the question.
        await wait;
        if (this.#unanswered) throw new Error('an answer was not written');
        this.#dispatchedEnd = record.offset;
        await this.#after?.(line);
        this.current = undefined;
      }
    } catch {
      // A reader that cannot go on (erased bytes, a refused commit) stops reading; the agent itself is not touched here.
      if (!this.#stopped) this.kill('SIGKILL');
    }
    if (this.#stopped) return;
    // Everything the agent wrote has been read: only now is its end said, so what it said last is never lost behind it.
    const end = await this.pipe.ended.catch(() => ({ status: null }) as { status: number | null; reason?: undefined });
    this.#end(end.status ?? undefined, end.reason);
  }

  /** `known` is false for a number that is no answer to anything of THIS life; `wait` is what a question of the agent still has to do. */
  #dispatch(frame: AgentFrame): { readonly known: boolean; readonly wait?: void | Promise<void> } {
    const kind = kindOf(frame);
    if (kind === 'response') {
      const id = (frame as { id: string | number }).id;
      const pending = typeof id === 'number' ? this.#pending.get(id) : undefined;
      if (pending !== undefined) {
        const failed = (frame as { error?: { code: number } }).error;
        this.#settle(
          id as number,
          failed === undefined ? ok((frame as { result?: unknown }).result) : err({ kind: 'error', code: failed.code }),
        );
        return { known: true };
      }
      // An earlier life's number: the question it answered is gone with that life, so the answer is dropped.
      return { known: typeof id === 'number' && id < this.life * LIFE_SIZE };
    }
    if (kind === 'request')
      return {
        known: true,
        wait: this.events.request(
          (frame as { id: string | number }).id,
          (frame as { method: string }).method,
          (frame as { params?: unknown }).params,
        ),
      };
    this.events.notification((frame as { method: string }).method, (frame as { params?: unknown }).params);
    return { known: true };
  }

  #end(status: number | undefined, reason?: 'too-much-unread' | 'nobody-came'): void {
    if (this.#ended) return;
    this.#ended = true;
    for (const id of [...this.#pending.keys()]) this.#settle(id, err({ kind: 'exited' }));
    this.events.exit(status, reason);
  }
}
