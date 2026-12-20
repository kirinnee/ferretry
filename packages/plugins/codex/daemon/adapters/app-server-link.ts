import { randomBytes } from 'node:crypto';
import type { ChildHandle, Clock, FencedPath, FerretId, SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { CodexLink, CodexLinkState, CodexRequestOptions, CodexRequestResult } from '../../contract/link.ts';
import { type CodexEvent, parseServerMessage, parseThreadReply } from '../lib/app-server/events.ts';
import { CodexRpc, notification, RPC_DEFAULT_TIMEOUT_MS } from '../lib/app-server/rpc.ts';
import {
  encodeClose,
  encodePing,
  encodePong,
  encodeText,
  readUpgradeResponse,
  upgradeRequest,
  WsReader,
} from '../lib/app-server/ws-frame.ts';

/**
 * The daemon's one connection to a ferret's own `codex app-server`: a second client of the server the ferret's TUI
 * already shares (docs/reply-streaming.md; the route is `codex app-server proxy --sock <path>`, a byte pipe to the
 * server's unix socket, with WebSocket framing done here over its stdin and stdout).
 *
 * Life of one connection: spawn the proxy → HTTP upgrade → `initialize` (with `experimentalApi`, which `thread/queue/*`
 * needs) → `initialized` → `thread/resume` of THE thread the launch named → `ready`. Nothing is asked of the server
 * before that, and the link says `ready` only after the resume answered, so a caller never acts on a thread the server
 * has not shown it.
 *
 * What it promises (the port's words, `contract/link.ts`):
 * - THE LAUNCH'S THREAD, NEVER "THE FIRST LOADED ONE". It resumes the id it was given and drops every event of any
 *   other thread: the server writes every thread's notifications to every client (measured on 0.174.0), and the TUI
 *   opens side threads beside the ferret's own. `thread/loaded/list` is never asked.
 * - IT NEVER ANSWERS A SERVER REQUEST. The TUI shares the server and the FIRST answer wins, so even `-32601` for a
 *   request this client does not read would pre-empt the TUI's approval. Requests become events (approvals) or are
 *   ignored; the one write this file makes in reply to the server is a pong or a close frame.
 * - ONE REQUEST'S DEADLINE FAILS THAT REQUEST ONLY. The id is then dead, so a late reply can never answer another.
 * - STOP ENDS OUR END. It closes the WebSocket and kills the proxy child; the server and the TUI are not touched.
 * - THE LOG HAS NAMES AND IDS ONLY: method names, ids, attempt counts, close codes and field PATHS. Never a delta, a
 *   thread's words, a command, a reason or a message the server wrote.
 *
 * A connection that is lost — the proxy died, the socket closed, a bad frame, an upgrade or handshake that did not
 * finish in time, a resume the server refused (a thread with no turn yet has no rollout to resume) — is replaced after a
 * capped, doubling wait. Every request that was waiting fails with `link-down`; on the new connection the stream says
 * `reconnected` (deltas in between are gone) and then re-states the thread with a snapshot.
 */

/** What the link may say about itself. Every member is a fixed word, a method name or an id. */
export interface CodexLinkLogEntry {
  readonly event:
    | 'connecting'
    | 'ready'
    | 'lost'
    | 'retry'
    | 'stopped'
    | 'ignored'
    | 'wire-error'
    | 'late-reply'
    | 'binary-frame'
    | 'overflow';
  readonly method?: string;
  readonly id?: string | number;
  readonly attempt?: number;
  readonly delayMs?: number;
  /** A fixed phrase naming why a connection was lost. */
  readonly why?: string;
  /** Field paths of a message that was not understood (never values). */
  readonly fields?: string;
  /** Only for `ignored`: the message was a server request, left unanswered. */
  readonly request?: true;
}

export interface CodexLinkOptions {
  readonly spawn: SpawnPort;
  readonly clock: Clock;
  /** The account's own `codex` wrapper, absolute (a bare name is looked up on a PATH the daemon may not share). */
  readonly binary: string;
  /** The server's socket: `<home>/fy/app.sock`. */
  readonly socketPath: string;
  /** THE thread: the one the launch named. */
  readonly threadId: string;
  readonly clientName: string;
  readonly clientVersion: string;
  readonly cwd?: FencedPath;
  /** The proxy needs `CODEX_HOME` to find the same server the ferret's pane runs. */
  readonly env?: Readonly<Record<string, string>>;
  readonly forFerret?: FerretId;
  readonly log?: (entry: CodexLinkLogEntry) => void;
  /** Fresh unpredictable bytes (masking keys, the upgrade key). Tests inject a counter. */
  readonly random?: (bytes: number) => Uint8Array;
  /** How long a request waits for its reply unless it says otherwise. */
  readonly requestTimeoutMs?: number;
  /** How long upgrade + handshake + resume get, together. */
  readonly connectTimeoutMs?: number;
  /** The wait before the n-th reconnect is `baseMs * 2^(n-1)`, never more than `capMs`. */
  readonly backoff?: { readonly baseMs: number; readonly capMs: number };
  /** Events a reader may fall behind by before it is told it lost some. */
  readonly maxQueuedEvents?: number;
  /**
   * How a server that is GONE is told from one that is quiet. The `proxy` is a byte pipe that does not close its output when
   * the server behind it dies (measured, codex-cli 0.174.0, a killed server), so silence is the only sign: every `intervalMs` a
   * ready connection pings, and one that heard NOTHING (a pong or any frame) for `missedLimit` intervals in a row is lost.
   */
  readonly heartbeat?: { readonly intervalMs: number; readonly missedLimit: number };
}

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_BACKOFF = { baseMs: 250, capMs: 15_000 } as const;
const DEFAULT_MAX_QUEUED = 5_000;
const DEFAULT_HEARTBEAT = { intervalMs: 5_000, missedLimit: 2 } as const;
/** How long a signalled proxy gets to die before the next signal (it is a byte pipe; it dies at once). */
const REAP_GRACE_MS = 250;
const CLOSE_NORMAL = 1000;

type Phase = 'upgrading' | 'handshaking' | 'ready' | 'over';

interface Waiter {
  readonly method: string;
  readonly settle: (result: CodexRequestResult) => void;
  readonly cancel: () => void;
}

/** One connection's own state: nothing on it survives a reconnect, so a late reply can never reach the next one. */
interface Connection {
  readonly child: ChildHandle;
  readonly key: string;
  readonly reader: WsReader;
  readonly rpc: CodexRpc;
  readonly waiters: Map<number, Waiter>;
  readonly cancelDeadline: () => void;
  /** Heartbeat intervals that passed with nothing heard; any byte from the server sets it back to 0. */
  silent: number;
  cancelBeat: (() => void) | undefined;
  phase: Phase;
  head: Uint8Array;
  /** Events held while opening. The reply's wire position separates older events from newer ones. */
  readonly held: CodexEvent[];
  snapshotAt: number;
}

interface Subscription {
  readonly queue: CodexEvent[];
  /** Set while a reader that fell behind waits for a FRESH snapshot: events heard meanwhile come after it, in order. */
  resync: CodexEvent[] | undefined;
  resyncOverflow: boolean;
  wake: (() => void) | undefined;
  closed: boolean;
}

const concat = (a: Uint8Array, b: Uint8Array): Uint8Array => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
};

export class CodexAppServerLink implements CodexLink<CodexEvent> {
  readonly #options: CodexLinkOptions;
  readonly #subscriptions = new Set<Subscription>();
  readonly #random: (bytes: number) => Uint8Array;
  #state: CodexLinkState = 'down';
  #connection: Connection | undefined;
  #attempts = 0;
  #everReady = false;
  #cancelRetry: (() => void) | undefined;
  #stopped = false;

  constructor(options: CodexLinkOptions) {
    this.#options = options;
    this.#random = options.random ?? (bytes => new Uint8Array(randomBytes(bytes)));
  }

  get state(): CodexLinkState {
    return this.#state;
  }

  /** Begin connecting. The link keeps itself connected until {@link stop}. */
  start(): void {
    if (this.#stopped || this.#connection !== undefined || this.#cancelRetry !== undefined) return;
    this.#connect();
  }

  // ── the port ───────────────────────────────────────────────────────────────────────────────────────────────────

  request(method: string, params: unknown, options?: CodexRequestOptions): Promise<CodexRequestResult> {
    const connection = this.#connection;
    if (this.#stopped) return Promise.resolve({ ok: false, reason: 'stopped', method });
    if (connection === undefined || connection.phase !== 'ready')
      return Promise.resolve({ ok: false, reason: 'link-down', method });
    return this.#call(connection, method, params, options?.timeoutMs ?? this.#options.requestTimeoutMs);
  }

  events(): AsyncIterable<CodexEvent> {
    const subscription: Subscription = {
      queue: [],
      resync: undefined,
      resyncOverflow: false,
      wake: undefined,
      closed: this.#stopped,
    };
    this.#subscriptions.add(subscription);
    const end = (): void => {
      subscription.closed = true;
      this.#subscriptions.delete(subscription);
      subscription.wake?.();
    };
    return {
      [Symbol.asyncIterator]: () => ({
        next: async (): Promise<IteratorResult<CodexEvent>> => {
          for (;;) {
            const event = subscription.queue.shift();
            if (event !== undefined) return { done: false, value: event };
            if (subscription.closed) return { done: true, value: undefined };
            await new Promise<void>(resolve => (subscription.wake = resolve));
            subscription.wake = undefined;
          }
        },
        return: async (): Promise<IteratorResult<CodexEvent>> => {
          end();
          return { done: true, value: undefined };
        },
      }),
    };
  }

  async stop(): Promise<void> {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#state = 'stopped';
    this.#cancelRetry?.();
    this.#cancelRetry = undefined;
    const connection = this.#connection;
    this.#connection = undefined;
    for (const subscription of this.#subscriptions) {
      subscription.closed = true;
      subscription.wake?.();
    }
    this.#subscriptions.clear();
    this.#log({ event: 'stopped' });
    if (connection === undefined) return;
    if (connection.phase !== 'over') this.#write(connection, encodeClose(CLOSE_NORMAL, 'stop', this.#random(4)));
    this.#finish(connection);
    await this.#reap(connection.child);
  }

  // ── one connection ─────────────────────────────────────────────────────────────────────────────────────────────

  #connect(): void {
    this.#cancelRetry = undefined;
    this.#state = 'connecting';
    this.#log({ event: 'connecting', attempt: this.#attempts + 1 });
    const { spawn, binary, socketPath, cwd, env, forFerret } = this.#options;
    const child = spawn.start(binary, ['app-server', 'proxy', '--sock', socketPath], {
      ...(cwd === undefined ? {} : { cwd }),
      ...(env === undefined ? {} : { env }),
      ...(forFerret === undefined ? {} : { forFerret }),
    });
    const key = Buffer.from(this.#random(16)).toString('base64');
    const connection: Connection = {
      child,
      key,
      reader: new WsReader(),
      rpc: new CodexRpc(),
      waiters: new Map(),
      cancelDeadline: this.#options.clock.after(
        milliseconds(this.#options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS),
        () => this.#lost(connection, 'the connection did not finish opening in time'),
      ),
      silent: 0,
      cancelBeat: undefined,
      phase: 'upgrading',
      head: new Uint8Array(0),
      held: [],
      snapshotAt: 0,
    };
    this.#connection = connection;
    // The proxy's own words are not read: it is a byte pipe, and what it says on stderr may name a path.
    void this.#discard(child);
    const gone = (): void => this.#lost(connection, 'the proxy exited');
    child.exited.then(gone, gone);
    void this.#pump(connection);
    this.#write(
      connection,
      new TextEncoder().encode(upgradeRequest({ host: 'localhost', path: '/', key: connection.key })),
    );
  }

  /** Drain without retaining or logging diagnostics. Closing this pipe can kill a proxy that writes a warning. */
  async #discard(child: ChildHandle): Promise<void> {
    const reader = child.stderr.getReader();
    let done = false;
    let cancelGrace: (() => void) | undefined;
    const afterExit = (): void => {
      if (done) return;
      // A descendant can inherit fd 2 after the proxy exits. Drain its final bytes, then release our retired pipe.
      cancelGrace = this.#options.clock.after(milliseconds(REAP_GRACE_MS), () => {
        void reader.cancel().catch(() => undefined);
      });
    };
    void child.exited.then(afterExit, afterExit);
    try {
      while (!(await reader.read()).done) {
        // Discard each chunk as it arrives; even an unbounded diagnostic stream uses bounded memory.
      }
    } catch {
      // The proxy's diagnostics cannot break its protocol connection.
    } finally {
      done = true;
      cancelGrace?.();
      reader.releaseLock();
    }
  }

  async #pump(connection: Connection): Promise<void> {
    const reader = connection.child.stdout.getReader();
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        this.#bytes(connection, next.value);
      }
    } catch {
      // A killed child's pipe errors mid-read; the connection is over either way.
    }
    this.#lost(connection, 'the proxy closed its output');
  }

  #bytes(connection: Connection, chunk: Uint8Array): void {
    if (connection.phase === 'over') return;
    connection.silent = 0;
    if (connection.phase !== 'upgrading') {
      this.#frames(connection, chunk);
      return;
    }
    connection.head = concat(connection.head, chunk);
    const answer = readUpgradeResponse(connection.head, connection.key);
    if (answer.type === 'need-more') return;
    if (answer.type === 'refused') {
      this.#lost(connection, 'the upgrade was refused');
      return;
    }
    connection.phase = 'handshaking';
    void this.#handshake(connection);
    this.#frames(connection, answer.rest);
  }

  /** initialize → initialized → resume the launch's thread → ready. */
  async #handshake(connection: Connection): Promise<void> {
    const { clientName, clientVersion, threadId } = this.#options;
    const hello = await this.#call(connection, 'initialize', {
      clientInfo: { name: clientName, title: clientName, version: clientVersion },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    if (!hello.ok) return this.#lost(connection, 'the handshake failed');
    this.#write(connection, this.#text(notification('initialized', {})));
    const resumed = await this.#call(connection, 'thread/resume', { threadId });
    if (!resumed.ok) return this.#lost(connection, 'the thread could not be resumed');
    const snapshot = parseThreadReply(resumed.result);
    if (snapshot.type === 'wire-error') {
      this.#log({ event: 'wire-error', method: 'thread/resume', fields: snapshot.reason });
      return this.#lost(connection, 'the resume reply was not understood');
    }
    if (connection.phase === 'over') return;
    connection.phase = 'ready';
    connection.cancelDeadline();
    this.#beat(connection);
    this.#attempts = 0;
    this.#state = 'ready';
    this.#log({ event: 'ready' });
    // Older handshake events cannot overwrite the authoritative snapshot. A reply and NEW events can share one read,
    // so use the reply's wire position, rather than the later async handshake continuation, as the boundary.
    // The gap belongs to the old socket: it must precede EVERY event heard on this one, including before resume replied.
    if (this.#everReady) this.#emit({ type: 'reconnected', threadId });
    this.#everReady = true;
    const older = connection.held.splice(0, connection.snapshotAt);
    for (const event of older) this.#emit(event);
    this.#emit(snapshot);
    for (const event of connection.held.splice(0)) this.#emit(event);
  }

  /** Ping at every interval, and give up on a connection that heard nothing for the limit's worth of them. */
  #beat(connection: Connection): void {
    const { intervalMs, missedLimit } = this.#options.heartbeat ?? DEFAULT_HEARTBEAT;
    connection.cancelBeat = this.#options.clock.after(milliseconds(intervalMs), () => {
      if (connection.phase !== 'ready') return;
      if (connection.silent >= missedLimit) {
        this.#lost(connection, 'the server went silent');
        return;
      }
      connection.silent += 1;
      this.#write(connection, encodePing(new Uint8Array(0), this.#random(4)));
      this.#beat(connection);
    });
  }

  #frames(connection: Connection, bytes: Uint8Array): void {
    for (const message of connection.reader.push(bytes)) {
      if (connection.phase === 'over') return;
      switch (message.type) {
        case 'text':
          this.#serverMessage(connection, message.text);
          break;
        case 'ping':
          this.#write(connection, encodePong(message.payload, this.#random(4)));
          break;
        case 'pong':
          break;
        case 'binary':
          this.#log({ event: 'binary-frame' });
          break;
        case 'close':
          this.#write(connection, encodeClose(message.code ?? CLOSE_NORMAL, '', this.#random(4)));
          this.#lost(
            connection,
            `the server closed the socket${message.code === undefined ? '' : ` (${message.code})`}`,
          );
          break;
        case 'protocol-error':
          this.#write(connection, encodeClose(message.code, '', this.#random(4)));
          this.#lost(connection, `the server broke the WebSocket protocol (${message.code})`);
          break;
      }
    }
  }

  #serverMessage(connection: Connection, text: string): void {
    const message = parseServerMessage(text);
    switch (message.type) {
      case 'reply':
      case 'rpc-error': {
        const outcome = connection.rpc.receive(message);
        if (outcome.type === 'late') {
          this.#log({ event: 'late-reply', id: outcome.id });
          return;
        }
        if (connection.phase === 'handshaking' && connection.waiters.get(outcome.id)?.method === 'thread/resume')
          connection.snapshotAt = connection.held.length;
        this.#settle(
          connection,
          outcome.id,
          outcome.type === 'reply'
            ? { ok: true, result: outcome.result }
            : {
                ok: false,
                reason: 'refused',
                method: outcome.method,
                message: outcome.message,
                ...(outcome.code === undefined ? {} : { code: outcome.code }),
              },
        );
        return;
      }
      case 'ignored':
        // NEVER ANSWERED, whether or not it is a request: the TUI shares the server and the first answer wins.
        this.#log({
          event: 'ignored',
          method: message.method,
          ...(message.rpcId === undefined ? {} : { id: message.rpcId }),
          ...(message.request ? { request: true as const } : {}),
        });
        return;
      case 'wire-error':
        this.#log({
          event: 'wire-error',
          fields: message.reason,
          ...(message.method === undefined ? {} : { method: message.method }),
          ...(message.rpcId === undefined ? {} : { id: message.rpcId }),
        });
        return;
      default:
        // An event. The server writes every thread's notifications to every client, so only this ferret's thread (and
        // the account's own `threadId: null` events) go on.
        if (message.threadId !== null && message.threadId !== this.#options.threadId) return;
        // The handshake emits events on the correct side of its snapshot, even when they share the reply's read.
        if (connection.phase === 'ready') this.#emit(message);
        else connection.held.push(message);
    }
  }

  // ── requests ───────────────────────────────────────────────────────────────────────────────────────────────────

  #call(connection: Connection, method: string, params: unknown, timeoutMs?: number): Promise<CodexRequestResult> {
    const wait = timeoutMs ?? this.#options.requestTimeoutMs ?? RPC_DEFAULT_TIMEOUT_MS;
    const { clock } = this.#options;
    let frame: Uint8Array;
    const asked = connection.rpc.request(method, params);
    try {
      frame = this.#text(asked);
    } catch {
      // Take only THIS request back out of flight; the others are waiting for real replies.
      connection.rpc.receive({ type: 'rpc-error', rpcId: asked.id, message: 'unwritable' });
      return Promise.resolve({
        ok: false,
        reason: 'refused',
        method,
        message: 'the request cannot be written as JSON',
      });
    }
    return new Promise<CodexRequestResult>(resolve => {
      connection.waiters.set(asked.id, {
        method,
        settle: resolve,
        // ITS OWN timer settles ITS OWN id: no reading of the wall clock, so a clock that steps back cannot leave a request waiting.
        cancel: clock.after(milliseconds(wait), () => this.#timedOut(connection, asked.id)),
      });
      this.#write(connection, frame);
    });
  }

  /** One request's own deadline passed: fail that request, and no other. */
  #timedOut(connection: Connection, id: number): void {
    const overdue = connection.rpc.abandon(id);
    if (overdue !== undefined) this.#settle(connection, id, { ok: false, reason: 'timeout', method: overdue.method });
  }

  #settle(connection: Connection, id: number, result: CodexRequestResult): void {
    const waiter = connection.waiters.get(id);
    if (waiter === undefined) return;
    connection.waiters.delete(id);
    waiter.cancel();
    waiter.settle(result);
  }

  // ── writing ────────────────────────────────────────────────────────────────────────────────────────────────────

  #text(message: unknown): Uint8Array {
    return encodeText(JSON.stringify(message), this.#random(4));
  }

  #write(connection: Connection, bytes: Uint8Array): void {
    if (connection.phase === 'over') return;
    try {
      connection.child.write(bytes);
    } catch {
      this.#lost(connection, 'the proxy could not be written to');
    }
  }

  // ── ending a connection ────────────────────────────────────────────────────────────────────────────────────────

  /** The connection is over, whatever the cause: every request waiting fails, and the proxy is let go. Idempotent. */
  #finish(connection: Connection): void {
    if (connection.phase === 'over') return;
    connection.phase = 'over';
    connection.cancelDeadline();
    connection.cancelBeat?.();
    const reason = this.#stopped ? 'stopped' : 'link-down';
    connection.rpc.failAll();
    for (const [id, waiter] of [...connection.waiters])
      this.#settle(connection, id, { ok: false, reason, method: waiter.method });
  }

  #lost(connection: Connection, why: string): void {
    if (connection.phase === 'over') return;
    this.#finish(connection);
    void this.#reap(connection.child);
    if (this.#stopped || this.#connection !== connection) return;
    this.#connection = undefined;
    this.#state = 'down';
    // A pending snapshot belongs to the dead connection. Reconnect will supply a new gap and snapshot.
    for (const subscription of this.#subscriptions) {
      subscription.resync = undefined;
      subscription.resyncOverflow = false;
      subscription.queue.length = 0;
    }
    this.#attempts += 1;
    const { baseMs, capMs } = this.#options.backoff ?? DEFAULT_BACKOFF;
    const delayMs = Math.min(capMs, baseMs * 2 ** (this.#attempts - 1));
    this.#log({ event: 'lost', why });
    this.#log({ event: 'retry', attempt: this.#attempts, delayMs });
    this.#cancelRetry = this.#options.clock.after(milliseconds(delayMs), () => this.#connect());
  }

  /** Signal the PROXY (never anything else), escalate, and never wait longer than the grace for either. */
  async #reap(child: ChildHandle): Promise<void> {
    const gone = (): true => true;
    const exited = async (): Promise<boolean> =>
      await Promise.race([
        child.exited.then(gone, gone),
        this.#options.clock.sleep(milliseconds(REAP_GRACE_MS)).then(() => false),
      ]);
    try {
      child.kill();
      if (await exited()) return;
      child.kill('SIGKILL');
      await exited();
    } catch {
      // Already gone.
    }
  }

  // ── events ─────────────────────────────────────────────────────────────────────────────────────────────────────

  #emit(event: CodexEvent): void {
    const limit = this.#options.maxQueuedEvents ?? DEFAULT_MAX_QUEUED;
    for (const subscription of this.#subscriptions) {
      if (subscription.resync !== undefined) {
        // Waiting for a snapshot: this event belongs AFTER it.
        if (subscription.resync.length >= limit) {
          subscription.resync.length = 0;
          subscription.resyncOverflow = true;
        }
        subscription.resync.push(event);
        continue;
      }
      if (subscription.queue.length >= limit) {
        // A reader this far behind has lost events; say so the one way the view understands.
        subscription.queue.length = 0;
        subscription.queue.push({ type: 'reconnected', threadId: this.#options.threadId });
        this.#log({ event: 'overflow' });
        // The gap marker alone leaves the view with a thread it can no longer state: ask the server for it again.
        if (this.#resnapshot(subscription, [event])) continue;
      }
      subscription.queue.push(event);
      subscription.wake?.();
    }
  }

  /**
   * Ask for the thread afresh, for ONE reader that lost events. Said whether the question was asked (the link is ready);
   * a link that is not ready re-states the thread by itself when it is, so this reader has nothing to wait for.
   */
  #resnapshot(subscription: Subscription, pending: CodexEvent[] = []): boolean {
    const connection = this.#connection;
    if (connection === undefined || connection.phase !== 'ready') return false;
    const { threadId } = this.#options;
    subscription.resync = pending;
    subscription.resyncOverflow = false;
    void this.#call(connection, 'thread/resume', { threadId }).then(resumed => {
      if (subscription.closed || subscription.resync !== pending || connection.phase !== 'ready') return;
      const snapshot = resumed.ok ? parseThreadReply(resumed.result) : undefined;
      if (snapshot?.type !== 'thread-snapshot') {
        if (snapshot !== undefined)
          this.#log({ event: 'wire-error', method: 'thread/resume', fields: snapshot.reason });
        this.#lost(connection, 'the overflow snapshot failed');
        return;
      }
      if (subscription.resyncOverflow) {
        // Events were lost AFTER this request began. Only a newer snapshot can fill that gap.
        this.#resnapshot(subscription);
        return;
      }
      subscription.queue.push(snapshot);
      for (const event of pending) subscription.queue.push(event);
      subscription.resync = undefined;
      subscription.wake?.();
    });
    return true;
  }

  #log(entry: CodexLinkLogEntry): void {
    this.#options.log?.(entry);
  }
}
