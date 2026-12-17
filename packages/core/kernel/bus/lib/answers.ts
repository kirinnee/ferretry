import { createHash } from 'node:crypto';
import {
  BUS_ERROR_SENTENCES,
  type BusError,
  type BusErrorCode,
  type BusFence,
  type BusPayload,
  type BusResult,
} from '../../contract/bus/index.ts';

/** An error value with its one fixed sentence (rule 5). `refused` is a handler's own word and is built by it. */
export function fail(code: Exclude<BusErrorCode, 'refused'>): { readonly ok: false; readonly error: BusError } {
  return { ok: false, error: { code, sentence: BUS_ERROR_SENTENCES[code] } };
}

/**
 * What identifies a request's CONTENT: the method, the body and the fence, hashed so the memory keeps 32 bytes and
 * not a megabyte. The deadline is not part of it: a retry may change its patience, never its meaning.
 */
export function fingerprint(method: string, body: BusPayload, fence: BusFence | undefined): string {
  const hash = createHash('sha256');
  hash.update(method);
  hash.update('\0');
  hash.update(body instanceof Uint8Array ? body : JSON.stringify(body));
  hash.update('\0');
  if (fence !== undefined) hash.update(`${fence.target}\0${fence.generation}`);
  return hash.digest('hex');
}

/** What the memory knows about a request id, for one caller. */
export type Lookup =
  | { readonly kind: 'new' }
  /** The id was used with a different request: the first stands (`conflict`). */
  | { readonly kind: 'conflict' }
  /** The same request is running now: its one answer is on its way, so a repeat adds nothing. */
  | { readonly kind: 'running' }
  /** The same request was answered: send that answer again, `replayed: true`. */
  | { readonly kind: 'answered'; readonly result: BusResult<BusPayload> };

type Entry =
  | { readonly state: 'running'; readonly print: string }
  | {
      readonly state: 'answered';
      readonly print: string;
      readonly result: BusResult<BusPayload>;
      readonly at: number;
      readonly bytes: number;
    };

export interface AnswerMemoryLimits {
  /** Answers kept per caller (the contract's `answerMemory`). */
  readonly entries: number;
  readonly ttlMs: number;
  /** One answer larger than this is not kept: a repeat of it runs again, which the contract allows for `none`. */
  readonly maxEntryBytes: number;
  /** All the bytes one caller's kept answers may hold. */
  readonly maxBytes: number;
}

/**
 * THE ANSWER MEMORY (rule 2 "Exactly once", the receiving half). Ids are PER SCOPE (the engine passes the caller AND the
 * host principal as one scope, so two principals of one plugin never share ids): the key is the scope and the id
 * together, so one plugin's ids never meet another's (and, over the host link, a forwarder that prefixes its own name
 * onto an id keeps two hosts apart the same way, FT-4). A `ledgered` method's true ledger is its store's row; this memory only
 * answers a repeat sooner and tells a changed body from a repeat.
 *
 * Bounded three ways: entries, age and bytes per caller. A running entry costs 32 bytes and is bounded by the caps.
 */
export class AnswerMemory {
  private readonly callers = new Map<string, Map<string, Entry>>();

  constructor(
    private readonly nowMs: () => number,
    private readonly limits: AnswerMemoryLimits,
  ) {}

  lookup(caller: string, id: string, print: string): Lookup {
    const entry = this.callers.get(caller)?.get(id);
    if (entry === undefined) return { kind: 'new' };
    if (entry.state === 'answered' && this.nowMs() - entry.at > this.limits.ttlMs) {
      this.drop(caller, id);
      return { kind: 'new' };
    }
    if (entry.print !== print) return { kind: 'conflict' };
    return entry.state === 'running' ? { kind: 'running' } : { kind: 'answered', result: entry.result };
  }

  /** The request was admitted and is running. */
  start(caller: string, id: string, print: string): void {
    let kept = this.callers.get(caller);
    if (kept === undefined) {
      kept = new Map();
      this.callers.set(caller, kept);
    }
    kept.set(id, { state: 'running', print });
  }

  /**
   * The request is answered. `keep: false` forgets it (a `timeout` or a `closed` is not THE answer: the same id may
   * be sent again and must run). A kept answer moves to the back of the age order.
   */
  finish(caller: string, id: string, result: BusResult<BusPayload>, bytes: number, keep: boolean): void {
    const kept = this.callers.get(caller);
    const entry = kept?.get(id);
    if (kept === undefined || entry === undefined) return;
    if (!keep || bytes > this.limits.maxEntryBytes) {
      this.drop(caller, id);
      return;
    }
    kept.delete(id);
    kept.set(id, { state: 'answered', print: entry.print, result, at: this.nowMs(), bytes });
    this.trim(caller, kept);
  }

  /** The oldest answers go first: past the age, the entry count or the byte budget. */
  private trim(caller: string, kept: Map<string, Entry>): void {
    let bytes = 0;
    let answered = 0;
    for (const entry of kept.values()) {
      if (entry.state === 'answered') {
        bytes += entry.bytes;
        answered += 1;
      }
    }
    const now = this.nowMs();
    for (const [id, entry] of kept) {
      if (entry.state !== 'answered') continue;
      if (answered <= this.limits.entries && bytes <= this.limits.maxBytes && now - entry.at <= this.limits.ttlMs)
        break;
      kept.delete(id);
      bytes -= entry.bytes;
      answered -= 1;
    }
    if (kept.size === 0) this.callers.delete(caller);
  }

  private drop(caller: string, id: string): void {
    const kept = this.callers.get(caller);
    kept?.delete(id);
    if (kept?.size === 0) this.callers.delete(caller);
  }
}
