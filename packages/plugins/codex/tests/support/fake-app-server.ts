/**
 * A fake `codex app-server`: a WebSocket server on a unix socket that answers the methods the link and the protocol
 * parts use (the S2 §6 list: initialize, thread/start, thread/resume, thread/loaded/list, turn/start,
 * turn/interrupt, thread/queue/add) with the shapes the pinned 0.174.0 server writes (tests/fixtures/app-server-0.174.0),
 * and can be told to misbehave: stay silent on a method, refuse one, drop every client, or put a server REQUEST to
 * the client and record who answered it.
 *
 * `fakeProxy` is the stand-in for `codex app-server proxy --sock <path>`: a spawn port whose child is a raw byte pipe
 * to this server's socket, exactly what the real one is (measured, M8).
 *
 * Tests are exempt from `banned-globals`; this is where they reach `node:net`.
 */
import { createServer, connect, type Server, type Socket } from 'node:net';
import { rmSync } from 'node:fs';
import type { ChildHandle, SpawnOptions, SpawnPort } from '@ferretry/kernel/contract';
import { acceptKeyFor } from '../../daemon/lib/app-server/ws-frame.ts';

export interface FakeThread {
  readonly id: string;
  status: 'idle' | 'active';
  /** A side thread the TUI opened beside the ferret's own (M7: `thread/loaded/list` shows both). */
  readonly side?: true;
  turns: { id: string; status: 'inProgress' | 'completed' }[];
}

/** One message a client sent: a request or notification (`method`), or the answer to one of OUR server requests. */
export interface FakeReceived {
  readonly method?: string;
  readonly id?: number | string;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: unknown;
}

interface FakeClient {
  readonly socket: Socket;
  upgraded: boolean;
  initialized: boolean;
  experimentalApi: boolean;
  buffer: Buffer;
}

const utf8 = (text: string): Buffer => Buffer.from(text, 'utf8');

function serverFrame(opcode: number, payload: Buffer): Buffer {
  const head =
    payload.length < 126
      ? Buffer.from([0x80 | opcode, payload.length])
      : Buffer.concat([Buffer.from([0x80 | opcode, 126]), Buffer.from([payload.length >> 8, payload.length & 255])]);
  return Buffer.concat([head, payload]);
}

export class FakeAppServer {
  readonly received: FakeReceived[] = [];
  readonly threads = new Map<string, FakeThread>();
  /** Every `thread/resume` that arrived, by thread id. */
  readonly resumed: string[] = [];
  /** `initialize` params, one per connection that made one. */
  readonly handshakes: unknown[] = [];
  /** Close frames clients sent (a clean stop sends one). */
  closes = 0;
  /** Methods the server never answers. */
  readonly silent = new Set<string>();
  /** Methods the server refuses, with the error it writes. */
  readonly refusing = new Map<string, { code: number; message: string }>();
  /** What `reply` answers a method with instead of its usual result. */
  readonly overrides = new Map<string, unknown>();
  /** Written in the SAME socket write as the reply to the method, so a client reads both in one chunk. */
  readonly followUps = new Map<string, () => void>();
  /** Notifications written before the method's snapshot reply, in the same socket write. */
  readonly beforeReplies = new Map<string, () => void>();
  /** Pongs clients sent back to our pings. */
  pongs = 0;
  /** Pings clients sent us. */
  pings = 0;
  /** A server that is gone without closing anything (a killed process behind a pipe that stays open): it answers NOTHING. */
  mute = false;
  /** `refuse`: answer the WebSocket upgrade with a 403. */
  upgrade: 'accept' | 'refuse' = 'accept';
  /** How many clients ever connected. */
  connections = 0;
  readonly #clients = new Set<FakeClient>();
  readonly #server: Server;
  #turn = 0;
  #request = 100;

  private constructor(
    readonly path: string,
    server: Server,
  ) {
    this.#server = server;
  }

  static async start(path: string): Promise<FakeAppServer> {
    rmSync(path, { force: true });
    let fake: FakeAppServer | undefined;
    const server = createServer(socket => {
      if (fake !== undefined) fake.#accept(socket);
    });
    await new Promise<void>(resolve => server.listen(path, resolve));
    fake = new FakeAppServer(path, server);
    return fake;
  }

  get clients(): number {
    return this.#clients.size;
  }

  addThread(id: string, extra: Partial<FakeThread> = {}): FakeThread {
    const thread: FakeThread = { id, status: 'idle', turns: [], ...extra };
    this.threads.set(id, thread);
    return thread;
  }

  /** Methods of the requests clients made, in order. */
  methods(): string[] {
    return this.received.flatMap(message => (message.method === undefined ? [] : [message.method]));
  }

  /** Write a notification to every connected, upgraded client. */
  notify(method: string, params: unknown): void {
    for (const client of this.#clients) if (client.upgraded) this.#send(client, { method, params });
  }

  /** Put a REQUEST to every client (an approval). Returns its id; a client's answer lands in {@link received}. */
  ask(method: string, params: unknown): number {
    this.#request += 1;
    const id = this.#request;
    for (const client of this.#clients) if (client.upgraded) this.#send(client, { id, method, params });
    return id;
  }

  /** Write bytes as they are, for a frame the server should never send. */
  raw(bytes: Buffer): void {
    for (const client of this.#clients) client.socket.write(bytes);
  }

  /** One well-formed server frame of any opcode (a ping, a binary frame, a close). */
  frame(opcode: number, payload: Buffer = Buffer.alloc(0)): void {
    this.raw(serverFrame(opcode, payload));
  }

  /** The answer to a request, written late or twice by hand. */
  reply(id: number, result: unknown): void {
    for (const client of this.#clients) if (client.upgraded) this.#send(client, { id, result });
  }

  /** A reply the way a streaming turn writes it: turn/started, item/started, the deltas, item/completed, turn/completed. */
  streamReply(threadId: string, pieces: readonly string[]): { turnId: string; itemId: string } {
    this.#turn += 1;
    const turnId = `turn-${this.#turn}`;
    const itemId = `item-${this.#turn}`;
    const turn = (status: string) => ({ id: turnId, status });
    this.notify('turn/started', { threadId, turn: turn('inProgress') });
    this.notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: itemId, text: '' } });
    for (const delta of pieces) this.notify('item/agentMessage/delta', { threadId, turnId, itemId, delta });
    this.notify('item/completed', {
      threadId,
      turnId,
      item: { type: 'agentMessage', id: itemId, text: pieces.join('') },
    });
    this.notify('turn/completed', { threadId, turn: turn('completed') });
    return { turnId, itemId };
  }

  /** Cut every client's connection; the server keeps listening. */
  dropClients(): void {
    for (const client of this.#clients) client.socket.destroy();
  }

  async stop(): Promise<void> {
    this.dropClients();
    await new Promise<void>(resolve => this.#server.close(() => resolve()));
    rmSync(this.path, { force: true });
  }

  // ── the wire ───────────────────────────────────────────────────────────────────────────────────────────────────

  #accept(socket: Socket): void {
    this.connections += 1;
    const client: FakeClient = {
      socket,
      upgraded: false,
      initialized: false,
      experimentalApi: false,
      buffer: Buffer.alloc(0),
    };
    this.#clients.add(client);
    socket.on('data', (chunk: Buffer) => this.#data(client, chunk));
    socket.on('close', () => this.#clients.delete(client));
    socket.on('error', () => undefined);
  }

  #data(client: FakeClient, chunk: Buffer): void {
    client.buffer = Buffer.concat([client.buffer, chunk]);
    if (!client.upgraded) {
      const end = client.buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      const head = client.buffer.subarray(0, end).toString('utf8');
      client.buffer = client.buffer.subarray(end + 4);
      const key = /sec-websocket-key:\s*(\S+)/iu.exec(head)?.[1] ?? '';
      if (this.upgrade === 'refuse') return void client.socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      client.socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKeyFor(key)}\r\n\r\n`,
      );
      client.upgraded = true;
    }
    for (;;) {
      const buf = client.buffer;
      if (buf.length < 2) return;
      const opcode = (buf[0] as number) & 0x0f;
      let length = (buf[1] as number) & 0x7f;
      let at = 2;
      if (length === 126) {
        if (buf.length < 4) return;
        length = buf.readUInt16BE(2);
        at = 4;
      }
      if (buf.length < at + 4 + length) return;
      const mask = buf.subarray(at, at + 4);
      const payload = Buffer.from(buf.subarray(at + 4, at + 4 + length));
      for (let i = 0; i < payload.length; i += 1) payload[i] = (payload[i] as number) ^ (mask[i % 4] as number);
      client.buffer = buf.subarray(at + 4 + length);
      if (opcode === 0x8) {
        this.closes += 1;
        client.socket.end(serverFrame(0x8, payload.subarray(0, 2)));
      } else if (opcode === 0x9) {
        this.pings += 1;
        if (!this.mute) client.socket.write(serverFrame(0xa, payload));
      } else if (opcode === 0xa) this.pongs += 1;
      else if (opcode === 0x1) this.#message(client, JSON.parse(payload.toString('utf8')) as FakeReceived);
    }
  }

  #batch: Buffer[] | undefined;

  #send(client: FakeClient, message: unknown): void {
    const frame = serverFrame(0x1, utf8(JSON.stringify(message)));
    if (this.#batch === undefined) client.socket.write(frame);
    else this.#batch.push(frame);
  }

  #message(client: FakeClient, message: FakeReceived): void {
    this.received.push(message);
    if (this.mute) return;
    const { method, id } = message;
    // An answer to one of our requests, or a notification (`initialized`): recorded, nothing more.
    if (method === undefined || id === undefined || this.silent.has(method)) return;
    const refused = this.refusing.get(method);
    const outcome =
      refused === undefined
        ? this.#answer(client, method, (message.params ?? {}) as Record<string, unknown>)
        : { error: refused };
    const followUp = this.followUps.get(method);
    const beforeReply = this.beforeReplies.get(method);
    this.#batch = followUp === undefined && beforeReply === undefined ? undefined : [];
    beforeReply?.();
    if ('error' in outcome) this.#send(client, { id, error: outcome.error });
    else this.#send(client, { id, result: this.overrides.has(method) ? this.overrides.get(method) : outcome.result });
    followUp?.();
    const batch = this.#batch;
    this.#batch = undefined;
    if (batch !== undefined) client.socket.write(Buffer.concat(batch));
  }

  #answer(
    client: FakeClient,
    method: string,
    params: Record<string, unknown>,
  ): { result: unknown } | { error: { code: number; message: string } } {
    const fail = (code: number, text: string) => ({ error: { code, message: text } });
    if (method === 'initialize') {
      if (client.initialized) return fail(-32600, 'Already initialized');
      client.initialized = true;
      const capabilities = (params.capabilities ?? {}) as { experimentalApi?: boolean };
      client.experimentalApi = capabilities.experimentalApi === true;
      this.handshakes.push(params);
      return {
        result: { userAgent: 'fake/0.174.0', codexHome: '/fake/home', platformFamily: 'unix', platformOs: 'linux' },
      };
    }
    if (!client.initialized) return fail(-32002, 'Not initialized');
    switch (method) {
      case 'thread/resume': {
        const thread = this.threads.get(String(params.threadId));
        if (thread === undefined) return fail(-32600, `no rollout found for thread id ${String(params.threadId)}`);
        this.resumed.push(thread.id);
        return { result: { thread: this.#thread(thread) } };
      }
      case 'thread/start':
        return { result: { thread: this.#thread(this.addThread(`thread-${this.threads.size + 1}`)) } };
      case 'thread/loaded/list':
        return { result: { data: [...this.threads.keys()], nextCursor: null } };
      case 'turn/start':
        this.#turn += 1;
        return { result: { turn: { id: `turn-${this.#turn}`, status: 'inProgress' } } };
      case 'turn/interrupt':
        return { result: {} };
      case 'thread/queue/add':
        if (!client.experimentalApi) return fail(-32600, 'thread/queue/add requires experimentalApi');
        return { result: { queuedSubmission: { id: 'queued-1', clientUserMessageId: 'user-msg-1' } } };
      default:
        return fail(-32601, `Method not found: ${method}`);
    }
  }

  #thread(thread: FakeThread): unknown {
    return {
      id: thread.id,
      ephemeral: thread.side === true,
      status: {
        type: thread.status === 'active' ? 'active' : 'idle',
        ...(thread.status === 'active' ? { activeFlags: [] } : {}),
      },
      turns: thread.turns,
    };
  }
}

// ── the stand-in for `codex app-server proxy --sock <path>` ─────────────────────────────────────────────────────────

interface FakeProxy {
  readonly program: string;
  readonly args: readonly string[];
  readonly options: SpawnOptions | undefined;
  /** Signals the link sent it, in order. */
  readonly signals: string[];
  /** Every byte the link wrote to its stdin, as text. */
  readonly stdin: string[];
  /** The proxy dies by itself (a crash, an OOM kill): its pipes end and `exited` settles. */
  die(code?: number): void;
}

export interface FakeProxySpawn {
  readonly port: SpawnPort;
  readonly proxies: FakeProxy[];
}

export interface FakeProxyOptions {
  /** Start children that exit at once and say nothing (the server is not there to join). */
  readonly dead?: () => boolean;
  /** Every write to the child's stdin throws the EPIPE a closed pipe gives. */
  readonly brokenStdin?: () => boolean;
  /** Ignore SIGTERM, and stay alive when the server hangs up: only SIGKILL ends the child. */
  readonly stubborn?: boolean;
}

export function fakeProxy(server: FakeAppServer, options: FakeProxyOptions = {}): FakeProxySpawn {
  const proxies: FakeProxy[] = [];
  const start = (program: string, args: readonly string[], spawnOptions?: SpawnOptions): ChildHandle => {
    const signals: string[] = [];
    const stdin: string[] = [];
    let out!: ReadableStreamDefaultController<Uint8Array>;
    let err!: ReadableStreamDefaultController<Uint8Array>;
    let settle!: (code: number | null) => void;
    const exited = new Promise<number | null>(resolve => {
      settle = resolve;
    });
    const stdout = new ReadableStream<Uint8Array>({
      start: controller => {
        out = controller;
      },
    });
    const stderr = new ReadableStream<Uint8Array>({
      start: controller => {
        err = controller;
      },
    });
    let over = false;
    const end = (code: number | null): void => {
      if (over) return;
      over = true;
      socket?.destroy();
      for (const controller of [out, err]) {
        try {
          controller.close();
        } catch {
          // the reader already cancelled this stream
        }
      }
      settle(code);
    };
    const socket = options.dead?.() === true ? undefined : connect(server.path);
    socket?.on('data', (chunk: Buffer) => out.enqueue(new Uint8Array(chunk)));
    socket?.on('close', () => {
      if (options.stubborn !== true) end(0);
    });
    socket?.on('error', () => undefined);
    if (socket === undefined) queueMicrotask(() => end(1));
    proxies.push({
      program,
      args,
      options: spawnOptions,
      signals,
      stdin,
      die: code => end(code ?? 137),
    });
    return {
      pid: 4000 + proxies.length,
      stdout,
      stderr,
      write: chunk => {
        if (options.brokenStdin?.() === true) throw Object.assign(new Error('EPIPE'), { code: 'EPIPE' });
        stdin.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('latin1'));
        socket?.write(chunk);
      },
      kill: signal => {
        signals.push(signal ?? 'SIGTERM');
        if (options.stubborn === true && (signal ?? 'SIGTERM') === 'SIGTERM') return;
        end(null);
      },
      exited,
      pipes: [],
      closePipes: () => undefined,
    };
  };
  const refuse = async (): Promise<never> => {
    throw new Error('not used by the link');
  };
  return { proxies, port: { start, run: refuse, runBytes: refuse } };
}
