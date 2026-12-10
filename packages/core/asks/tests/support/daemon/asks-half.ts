import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeGate, ownerStanding } from '@ferretry/core-gate/contract/testing';
import type { CallerGovernance } from '@ferretry/core-gate/contract';
import {
  ApiError,
  type ApiRequest,
  type CallStanding,
  type KernelPorts,
  type Log,
  type RouteHandler,
  type JobSpec,
  type StatePort,
} from '@ferretry/kernel/contract';
import { type HookInvoker, type Needer, providedFor } from '@ferretry/kernel/manifest';
import { bunWorkers, workersFor } from '@ferretry/kernel/host';
import { testArrival, fixedClock, owner, type DrivenClock } from '@ferretry/kernel/testing';
import type { AgendaFerretsContext } from '../../../contract/index.ts';
import { isAgendaSessionId } from '../../../daemon/lib/agenda/index.ts';
import asksDaemon from '../../../daemon/index.ts';
import manifest from '../../../manifest.ts';
import { asksStateAt } from './agenda-state.ts';

/**
 * What the kernel hands a route about its caller's grants: only what a case passes explicitly. A standing that carries
 * its own governance keeps it, and one that names none stays ungoverned, as it always was.
 */
const governanceOf = (governance?: CallerGovernance): { governance?: CallerGovernance } =>
  governance === undefined ? {} : { governance };

/**
 * Ferrets' half of `agenda.context` when a case names none: every well-formed ferret id exists and every ferret is a
 * lead. A case that tests lineage passes its own under `'agenda.context:ferrets'`, or `'unavailable'` for Ferrets off.
 */
const EVERY_FERRET: AgendaFerretsContext = {
  has: async id => isAgendaSessionId(id),
  leadOf: async () => undefined,
  addressOf: async id => id,
  get: async () => undefined,
  all: async () => [],
};

/**
 * The fixed clock never fires a timer by itself, so its `sleep(0)` (the turn the daemon gives the event loop between
 * agenda version archives) would wait for an `advance` no handler test makes: a close of several items at once hung for
 * ever. A zero sleep is one real turn; any other keeps the clock's own timer.
 */
const withZeroSleepTurn = (clock: DrivenClock): DrivenClock => ({
  ...clock,
  sleep: async (delay, signal) => {
    if (delay > 0) return await clock.sleep(delay, signal);
    await new Promise<void>(resolve => setImmediate(resolve));
  },
});

/** What a handler answered, as a client reads it. */
export interface Answered {
  readonly status: number;
  readonly body: string;
  json<T = unknown>(): T;
}

const silent: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silent,
};

/**
 * The Asks daemon half built over a REAL kernel state folder in a temporary home, with the hook providers a test
 * chooses, and its route handlers called with a Gate standing. Admission (who may call which route) is Gate's and is
 * not run here: these are handler tests. The kernel's in-memory test host cannot hold this half's opaque files yet.
 */
export async function asksHalf(
  providers: Readonly<Record<string, unknown>> = {},
  options: {
    home?: string;
    wrapState?: (state: StatePort) => StatePort;
    resurfaceAfterMinutes?: number;
    /** The kernel clock; a perf case gives one whose `sleep` really yields a turn. Default: a fixed clock. */
    clock?: DrivenClock;
  } = {},
) {
  const home = options.home ?? (await mkdtemp(join(tmpdir(), 'asks-half-')));
  const clock = options.clock ?? withZeroSleepTurn(fixedClock());
  const hooks = {
    provider: (hook: { readonly name: string }, key: string) => {
      const name = `${hook.name}:${key}`;
      if (Object.hasOwn(providers, name)) return providers[name] ?? 'unavailable';
      return hook.name === 'agenda.context' && key === 'ferrets' ? EVERY_FERRET : 'unavailable';
    },
    providers: () => new Map(),
  } as unknown as HookInvoker;
  const jobs: JobSpec[] = [];
  const events: { name: string; payload: unknown }[] = [];
  const stops: (() => void | Promise<void>)[] = [];
  const stored = asksStateAt(home);
  const pending = new Set<Promise<unknown>>();
  // Once closed, a state call never starts: work a send let go of after the drain would otherwise write into the
  // removed home and fail the NEXT test with ENOENT.
  let closed = false;
  const tracked = new Proxy(options.wrapState?.(stored) ?? stored, {
    get(target, key) {
      const value = Reflect.get(target, key);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (closed) return new Promise<never>(() => undefined);
        const result = Reflect.apply(value, target, args);
        if (result instanceof Promise) {
          pending.add(result);
          void result.then(
            () => pending.delete(result),
            () => pending.delete(result),
          );
        }
        return result;
      };
    },
  });
  const drain = async () => {
    await Bun.sleep(0);
    while (pending.size > 0) await Promise.allSettled([...pending]);
  };
  /**
   * Resolves once nothing the half started is still waiting on its state: a detached step (a timer's flush, a send
   * let go of) has finished its reads and writes, whatever real time they took. A macrotask turn first, so every
   * continuation that only needed microtasks has issued its next state call; then wait for the calls in flight.
   */
  const settle = async () => {
    for (;;) {
      await Bun.sleep(0);
      if (pending.size === 0) return;
      await Promise.allSettled([...pending]);
    }
  };
  // The v2 store's worker thread, granted its one sqlite file the way the host grants it; ended with the half.
  const started: { terminate(): Promise<void> }[] = [];
  const workers = workersFor(
    {
      start: (url, startOptions) => {
        const handle = bunWorkers().start(url, startOptions);
        started.push(handle);
        return handle;
      },
    },
    () => (def, name) => stored.sqliteGrant(def, name),
  );
  const kernel = {
    clock,
    workers,
    log: silent,
    state: tracked,
    jobs: { add: (job: JobSpec) => jobs.push(job) },
    events: { publish: (event: { name: string }, payload: unknown) => events.push({ name: event.name, payload }) },
    lifecycle: { onStop: (stop: () => void | Promise<void>) => stops.push(stop) },
    config: {
      file: () =>
        options.resurfaceAfterMinutes === undefined
          ? undefined
          : { resurfaceAfterMinutes: options.resurfaceAfterMinutes },
    },
  } as unknown as KernelPorts;
  const build = asksDaemon.build;
  if (build === undefined) throw new Error('the Asks daemon half has no build');
  const half = build({ manifest, needs: { gate: new FakeGate() }, uses: {}, kernel, hooks } as never) as unknown as {
    readonly routes: Readonly<Record<string, RouteHandler>>;
    readonly provides: { readonly asks: unknown; readonly asksV2: unknown };
  };
  type Asks = import('../../../contract/index.ts').AsksApi;
  /** The Asks view the kernel hands the plugin with this id: only the Vault's has `tell`. */
  const asksFor = (id: string): Asks =>
    providedFor(half.provides.asks, { id, permissions: {}, ownedSecretReferences: () => new Set() } as Needer) as Asks;
  type AsksV2 = import('../../../contract/v2/index.ts').AsksApiV2;
  /** The v2 view the kernel hands the plugin with this id (`tell` only on the Vault's and Accounts'). */
  const asksV2For = (id: string): AsksV2 =>
    providedFor(half.provides.asksV2, {
      id,
      permissions: {},
      ownedSecretReferences: () => new Set(),
    } as Needer) as AsksV2;
  return {
    home,
    clock,
    asksV2For,
    /** The Vault's view (the one with `tell`); the other tests use no more than every view has. */
    asks: asksFor('vault'),
    asksFor,
    settle,
    events,
    jobs,
    start: async () => {
      // The v2 jobs (`asks-*`) need the kernel's worker thread, which this v1-engine harness does not have: their own rig runs them.
      for (const job of jobs.filter(each => !each.id.startsWith('asks-'))) await job.run(new AbortController().signal);
    },
    restart: async () => {
      for (const stop of stops) await stop();
      await Promise.allSettled(started.map(async handle => await handle.terminate()));
      await drain();
      return asksHalf(providers, {
        home,
        ...(options.resurfaceAfterMinutes === undefined
          ? {}
          : { resurfaceAfterMinutes: options.resurfaceAfterMinutes }),
      });
    },
    async call(
      key: string,
      params: Readonly<Record<string, string>>,
      body?: unknown,
      standing: CallStanding = ownerStanding(),
      governance?: CallerGovernance,
    ): Promise<Answered> {
      const handler = half.routes[key];
      if (handler === undefined) throw new Error(`no handler for ${key}`);
      const [method, path] = key.split(' ') as [string, string];
      const request: ApiRequest = {
        method,
        path,
        query: new Map(),
        // A client sends a fresh request id with every call; a human's answer is refused without one.
        headers: new Map([['x-fy-request-id', crypto.randomUUID()]]),
        arrival: testArrival(owner()),
        text: async () => (body === undefined ? '' : JSON.stringify(body)),
      };
      let status: number;
      let text: string;
      try {
        const response = await handler({
          request,
          params: new Map(Object.entries(params)),
          ...standing,
          ...governanceOf(governance),
        });
        status = response.status;
        text = response.body;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        status = error.status;
        text = JSON.stringify({ error: error.message, code: error.code });
      }
      return { status, body: text, json: <T>() => JSON.parse(text) as T };
    },
    close: async () => {
      for (const stop of stops) await stop();
      await Promise.allSettled(started.map(async handle => await handle.terminate()));
      await drain();
      closed = true;
      await rm(home, { recursive: true, force: true });
    },
  };
}
