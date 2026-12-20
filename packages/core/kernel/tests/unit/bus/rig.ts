import type { Cancel } from '../../../contract/ports/clock.ts';
import type { PluginId } from '../../../contract/ids.ts';
import {
  BUS_LIMITS,
  BUS_PROTOCOL,
  type BuildHash,
  type BusApi,
  type BusClosed,
  type BusFence,
  type BusFenceReader,
  type BusFrame,
  type BusLimits,
  type BusPayload,
  type BusPeer,
  type BusRequestId,
  type BusResult,
  type HelloFrame,
  type HostPrincipal,
  type LedgerReceipt,
  type ProcessEpoch,
  type ProcessIdentity,
  type ProcessInstance,
  type ProcessKind,
  type TransportSend,
  type WelcomeFrame,
} from '../../../contract/bus/index.ts';
import {
  BusEngine,
  type Admission,
  type EngineMethod,
  type RawHandler,
  type SizedTransport,
  type StreamSource,
} from '../../../bus/index.ts';
import { fixedClock, type DrivenClock } from '../../../testing/clock.ts';

/** Lets every queued microtask and message run: a delivery here is one microtask hop. */
export const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

export const plugin = (name: string): PluginId => name as PluginId;
export const rid = (id: string): BusRequestId => id as BusRequestId;
export const OWNER = plugin('work');
export const OTHER = plugin('chat');
export const PRINCIPAL: HostPrincipal = { kind: 'owner' };
const BUILD = 'a'.repeat(64) as BuildHash;
export const IDENTITY: ProcessIdentity = {
  kind: 'tails' as ProcessKind,
  owner: OWNER,
  instance: 'main' as ProcessInstance,
  epoch: 1 as ProcessEpoch,
};
export const HELLO: HelloFrame = { t: 'hello', protocol: BUS_PROTOCOL, build: BUILD, identity: IDENTITY };

export function welcome(limits: Partial<BusLimits> = {}): WelcomeFrame {
  return {
    t: 'welcome',
    protocol: BUS_PROTOCOL,
    grants: { roots: [], masks: false, state: [] },
    hostMethods: ['state.read'],
    limits: { ...BUS_LIMITS, ...limits },
    budget: { crashes: 0, of: 3, windowMs: 600_000 },
  };
}

/** One end of an in-memory pair: frames are cloned (as a wire would) and arrive one microtask later. */
export class MemoryTransport<Out> implements SizedTransport<Out> {
  readonly sent: Out[] = [];
  peer: MemoryTransport<unknown> | undefined;
  full = false;
  closedWith: BusClosed | undefined;
  /** Frames a test wants the engine to think cannot be encoded. */
  unencodable: (frame: Out) => boolean = () => false;
  private readonly frames = new Set<(frame: unknown) => void>();
  private readonly drains = new Set<() => void>();
  private readonly closers = new Set<(closed: BusClosed) => void>();

  measure(frame: Out): number | undefined {
    return this.unencodable(frame) ? undefined : (JSON.stringify(frame)?.length ?? 0);
  }

  send(frame: Out): TransportSend {
    if (this.closedWith !== undefined) return 'closed';
    if (this.full) return 'full';
    this.sent.push(frame);
    const clone = structuredClone(frame);
    queueMicrotask(() => this.peer?.receive(clone));
    return 'sent';
  }

  /** What the other side hears from this one, as raw wire values (a test may send anything). */
  receive(raw: unknown): void {
    if (this.closedWith === undefined) for (const listener of [...this.frames]) listener(raw);
  }

  setFull(full: boolean): void {
    this.full = full;
    if (!full) for (const listener of [...this.drains]) listener();
  }

  onFrame(listener: (frame: unknown) => void): Cancel {
    this.frames.add(listener);
    return () => this.frames.delete(listener);
  }
  onDrain(listener: () => void): Cancel {
    this.drains.add(listener);
    return () => this.drains.delete(listener);
  }
  onClosed(listener: (closed: BusClosed) => void): Cancel {
    this.closers.add(listener);
    return () => this.closers.delete(listener);
  }
  close(closed?: BusClosed): void {
    if (this.closedWith !== undefined) return;
    this.closedWith = closed ?? { code: 'ended', sentence: 'closed' };
    for (const listener of [...this.closers]) listener(this.closedWith);
    const peer = this.peer;
    queueMicrotask(() => peer?.close());
  }
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

const RECEIPT = {} as LedgerReceipt;
export const ok = (value: BusPayload): BusResult<BusPayload> => ({ ok: true, value });

/** The methods the test process answers. */
const PROCESS_METHODS: Record<string, EngineMethod> = {
  read: { effect: 'none' },
  write: { effect: 'ledgered' },
  send: { effect: 'none', lane: 'send' },
  stop: { effect: 'none', fenced: true, lane: 'stop' },
  hang: { effect: 'none' },
  boom: { effect: 'none' },
  noreceipt: { effect: 'ledgered' },
  big: { effect: 'none' },
  odd: { effect: 'none' },
  fresh: { effect: 'none', replay: false },
};

export interface Rig {
  readonly clock: DrivenClock;
  readonly host: BusEngine;
  readonly proc: BusEngine;
  readonly hostT: MemoryTransport<BusFrame>;
  readonly procT: MemoryTransport<BusFrame>;
  /** How many times each process handler ran. */
  readonly ran: Record<string, number>;
  /** The gate `send` and `hang` wait on. */
  readonly gate: Deferred<void>;
  /** The host's peer for `OWNER`. */
  readonly ask: BusPeer<BusApi>;
}

export interface RigOptions {
  readonly welcome?: Partial<BusLimits>;
  readonly fences?: BusFenceReader;
  readonly lanes?: Record<string, number>;
  readonly procSources?: Record<string, StreamSource>;
  readonly hostSources?: Record<string, StreamSource>;
  readonly admit?: (hello: HelloFrame) => Admission;
  readonly onUnwell?: (sentence: string) => void;
  readonly onDrain?: () => void;
  /** Process: runs before `drained` is sent. */
  readonly beforeDrained?: () => Promise<void>;
  /** Host: runs after the welcome was sent. */
  readonly onAdmitted?: () => void;
  /** Do not start the handshake: the test does it by hand. */
  readonly manual?: boolean;
}

export async function makeRig(options: RigOptions = {}): Promise<Rig> {
  const clock = fixedClock();
  const hostT = new MemoryTransport<BusFrame>();
  const procT = new MemoryTransport<BusFrame>();
  hostT.peer = procT as MemoryTransport<unknown>;
  procT.peer = hostT as MemoryTransport<unknown>;
  const ran: Record<string, number> = {};
  const gate = deferred<void>();
  const count = (name: string): void => {
    ran[name] = (ran[name] ?? 0) + 1;
  };
  const handlers: Record<string, RawHandler> = {
    read: async body => {
      count('read');
      return ok(body);
    },
    write: async body => {
      count('write');
      return { ok: true, value: { value: body, receipt: RECEIPT } };
    },
    send: async () => {
      count('send');
      await gate.promise;
      return ok('sent');
    },
    stop: async (_body, context) => {
      count('stop');
      return ok(context.fence?.generation ?? null);
    },
    hang: async (_body, context) =>
      new Promise(resolve => context.signal.addEventListener('abort', () => resolve(ok('aborted')))),
    boom: async () => {
      throw new Error('lower layer text');
    },
    noreceipt: async () => ({ ok: true, value: { value: 1 } as never }),
    big: async () => ok('x'.repeat(2_000)),
    fresh: async body => {
      count('fresh');
      return ok(body);
    },
    odd: async (_body, context) =>
      ok({ from: context.from === 'host' ? 'host' : 'process', p: context.principal ?? null }),
  };
  const host = new BusEngine({
    side: 'host',
    transport: hostT as SizedTransport<never>,
    clock,
    admit: options.admit ?? (() => ({ ok: true, welcome: welcome(options.welcome) })),
    methods: { ping: { effect: 'none' } },
    handlers: { ping: async () => ok('pong') },
    ...(options.hostSources === undefined ? {} : { sources: options.hostSources }),
    ...(options.fences === undefined ? {} : { fences: options.fences }),
    hooks: {
      ...(options.onUnwell === undefined ? {} : { onUnwell: options.onUnwell }),
      ...(options.onAdmitted === undefined ? {} : { onAdmitted: options.onAdmitted }),
    },
  });
  const proc = new BusEngine({
    side: 'process',
    transport: procT as SizedTransport<never>,
    clock,
    hello: HELLO,
    methods: PROCESS_METHODS,
    handlers,
    ...(options.lanes === undefined ? {} : { lanes: options.lanes }),
    ...(options.procSources === undefined ? {} : { sources: options.procSources }),
    ...(options.fences === undefined ? {} : { fences: options.fences }),
    hooks: {
      ...(options.onDrain === undefined ? {} : { onDrain: options.onDrain }),
      ...(options.beforeDrained === undefined ? {} : { beforeDrained: options.beforeDrained }),
    },
  });
  if (options.manual !== true) {
    host.start();
    proc.start();
    await settle();
  }
  return { clock, host, proc, hostT, procT, ran, gate, ask: host.peer({ caller: OWNER, principal: PRINCIPAL }) };
}

export const fence = (target: string, generation: number): BusFence => ({ target, generation });

export type LooseCall = (
  id: BusRequestId,
  method: string,
  body: BusPayload,
  options?: { readonly deadlineMs?: number; readonly fence?: BusFence },
) => Promise<BusResult<BusPayload>>;
/** A peer's `call` without the per-method types: a test sends methods and options the types would refuse on purpose. */
export const loose = (peer: BusPeer<BusApi>): LooseCall => peer.call as unknown as LooseCall;

export const errorCode = (result: BusResult<BusPayload>): string => (result.ok ? 'ok' : result.error.code);
