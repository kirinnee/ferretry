import type { ChildHandle } from '@ferretry/kernel/contract';
import { type Duration, err, milliseconds, ok, type Result } from '@ferretry/std';
import { EOF_GRACE_MS, MAX_PENDING_REQUESTS } from '../../contract/index.ts';
import {
  decodeFrame,
  encodeError,
  encodeNotification,
  encodeRequest,
  encodeResult,
  type FrameFault,
  kindOf,
  LineSplitter,
} from '../lib/codec.ts';

/** Why a request of ours got no result: the agent's own error CODE (its words are never kept), the deadline, or the child's end. */
export type RpcFailure =
  | { readonly kind: 'error'; readonly code: number }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'exited' }
  | { readonly kind: 'busy' };

/** What the child's lines turn into for the session that owns it. */
export interface ChildEvents {
  /** The agent asks us something (a permission, or a method we do not offer: answered `-32601` by the child itself). */
  request(id: string | number, method: string, params: unknown): void | Promise<void>;
  notification(method: string, params: unknown): void;
  /** The child wrote something that is not a frame, or too much: it is ended and this says why, in fixed words. */
  fault(fault: FrameFault | 'unknown_response'): void;
  /** The child ended. `status` is its exit code, absent when a signal ended it; `reason` is a held agent's holder, when it ended it. */
  exit(status: number | undefined, reason?: 'too-much-unread' | 'nobody-came'): void;
}

export interface Deadlines {
  after(delay: Duration, fn: () => void): () => void;
}

interface Pending {
  readonly resolve: (result: Result<unknown, RpcFailure>) => void;
  readonly cancel: () => void;
  /** Called at the very instant the result is known, inside the step that read it. */
  readonly settled?: (result: Result<unknown, RpcFailure>) => void;
}

/** What the runner needs of an agent child, whether it is the daemon's own (this file) or one a holder keeps (held-agent.ts). */
export interface AgentPeer {
  readonly pid: number;
  stderrBytes: number;
  call(
    method: string,
    params: unknown,
    deadline?: Duration,
    written?: () => void,
    id?: number,
    settled?: (result: Result<unknown, RpcFailure>) => void,
  ): Promise<Result<unknown, RpcFailure>>;
  notify(method: string, params: unknown): void;
  /** Whether the line was WRITTEN: an answer that was not written is not given. */
  respond(id: string | number, result: unknown): boolean;
  respondError(id: string | number, code: number, message: string): boolean;
  kill(signal: 'SIGTERM' | 'SIGKILL'): void;
  sweepGroup(): void;
}

/**
 * ONE AGENT CHILD AS A JSON-RPC PEER over its stdin and stdout. It owns the pump (lines in, frames out), the pending
 * requests and their deadlines, and nothing about what the methods mean. Stderr is drained and only COUNTED: its bytes
 * can carry a token, so none is ever kept as text.
 */
export class AgentChild implements AgentPeer {
  readonly #pending = new Map<number, Pending>();
  #next = 1;
  #ended = false;
  #swept = false;
  #cancelEof: () => void = () => undefined;
  /** How much the child wrote to stderr; the text is dropped as it arrives. */
  stderrBytes = 0;

  constructor(
    private readonly child: ChildHandle,
    private readonly events: ChildEvents,
    private readonly clock: Deadlines,
  ) {
    void this.#pump();
    void this.#drain();
    void child.exited.then(
      status => this.#end(status ?? undefined),
      () => this.#end(undefined),
    );
  }

  get pid(): number {
    return this.child.pid;
  }

  /**
   * One request: its result, or why there is none. At most {@link MAX_PENDING_REQUESTS} are in flight. `written` is called once the
   * request is in the child's stdin, before anything the child says to it can be read, and never when it was not written.
   */
  call(
    method: string,
    params: unknown,
    deadline?: Duration,
    written?: () => void,
    given?: number,
    settled?: (result: Result<unknown, RpcFailure>) => void,
  ): Promise<Result<unknown, RpcFailure>> {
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

  notify(method: string, params: unknown): void {
    this.#write(encodeNotification(method, params));
  }

  respond(id: string | number, result: unknown): boolean {
    return this.#write(encodeResult(id, result));
  }

  respondError(id: string | number, code: number, message: string): boolean {
    return this.#write(encodeError(id, code, message));
  }

  /**
   * Signals the child's group, while the child is alive. Once it is reaped the handle is retired: its pid (and the group it led) can
   * belong to another process by now, so no signal is ever sent to it again, whoever asks (the one sweep at the reap is {@link sweepGroup}).
   */
  kill(signal: 'SIGTERM' | 'SIGKILL'): void {
    if (this.#ended) return;
    this.#signal(signal);
  }

  /**
   * The ONE group signal after the child is reaped, sent at that instant by its end (never again): whatever the child left running in
   * its group (a descendant holding a pipe) ends with it. The group can only be one the child led, because it was reaped a moment ago.
   */
  sweepGroup(): void {
    if (this.#swept) return;
    this.#swept = true;
    this.#signal('SIGKILL');
  }

  #signal(signal: 'SIGTERM' | 'SIGKILL'): void {
    try {
      this.child.kill(signal);
    } catch {
      // already gone
    }
  }

  #write(line: string): boolean {
    if (this.#ended) return false;
    try {
      this.child.write(line);
      return true;
    } catch {
      return false;
    }
  }

  #settle(id: number, result: Result<unknown, RpcFailure>): void {
    const pending = this.#pending.get(id);
    if (pending === undefined) return;
    this.#pending.delete(id);
    pending.cancel();
    pending.settled?.(result);
    pending.resolve(result);
  }

  #end(status: number | undefined): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#cancelEof();
    for (const id of [...this.#pending.keys()]) this.#settle(id, err({ kind: 'exited' }));
    this.events.exit(status);
  }

  /**
   * The child closed its stdout: it can never answer again, so it is ended. It gets {@link EOF_GRACE_MS} to exit by itself (its
   * own status is then the one reported); one that stays alive with no way to speak is killed, its whole group with it.
   */
  #eof(): void {
    if (this.#ended) return;
    this.#cancelEof = this.clock.after(milliseconds(EOF_GRACE_MS), () => this.kill('SIGKILL'));
  }

  #fault(fault: FrameFault | 'unknown_response'): void {
    this.events.fault(fault);
    this.kill('SIGKILL');
  }

  async #pump(): Promise<void> {
    const splitter = new LineSplitter();
    const reader = this.child.stdout.getReader();
    try {
      for (;;) {
        const read = await reader.read();
        if (read.done) return this.#eof();
        const lines = splitter.push(read.value);
        if (!lines.ok) return this.#fault(lines.error);
        for (const line of lines.value) {
          const frame = decodeFrame(line);
          if (!frame.ok) return this.#fault(frame.error);
          const value = frame.value;
          const kind = kindOf(value);
          if (kind === 'response') {
            const id = (value as { id: string | number }).id;
            const pending = typeof id === 'number' ? this.#pending.get(id) : undefined;
            if (pending === undefined) return this.#fault('unknown_response');
            const failed = (value as { error?: { code: number } }).error;
            this.#settle(
              id as number,
              failed === undefined
                ? ok((value as { result?: unknown }).result)
                : err({ kind: 'error', code: failed.code }),
            );
          } else if (kind === 'request') {
            // An answer that was not written (the agent has just ended) rejects here: the agent is gone, there is nothing to read again.
            void Promise.resolve(
              this.events.request(
                (value as { id: string | number }).id,
                (value as { method: string }).method,
                (value as { params?: unknown }).params,
              ),
            ).catch(() => undefined);
          } else {
            this.events.notification((value as { method: string }).method, (value as { params?: unknown }).params);
          }
        }
      }
    } catch {
      // a broken pipe is the child's end, which `exited` reports
    } finally {
      reader.releaseLock();
    }
  }

  async #drain(): Promise<void> {
    const reader = this.child.stderr.getReader();
    try {
      for (;;) {
        const read = await reader.read();
        if (read.done) return;
        this.stderrBytes += read.value.byteLength;
      }
    } catch {
      // nothing to drain
    } finally {
      reader.releaseLock();
    }
  }
}
