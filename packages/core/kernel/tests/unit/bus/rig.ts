import {
  type BusApi,
  type BusFence,
  type BusFenceReader,
  type BusFrame,
  type BusLimits,
  type BusPayload,
  type BusPeer,
  type BusRequestId,
  type BusResult,
  type HelloFrame,
  type LedgerReceipt,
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
import { HELLO, MemoryTransport, OWNER, PRINCIPAL, settle, welcome } from '../../../testing/memory-bus.ts';

// The pair and the identity are shared with the packages that test over a real bus (`@ferretry/kernel/testing`).
export {
  HELLO,
  IDENTITY,
  MemoryTransport,
  OTHER,
  OWNER,
  PRINCIPAL,
  plugin,
  rid,
  settle,
  welcome,
} from '../../../testing/memory-bus.ts';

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
