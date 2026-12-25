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
import { bunWorkers, state, workersFor } from '@ferretry/kernel/host';
import {
  FakeRetention,
  inThreadDatabases,
  testArrival,
  fixedClock,
  owner,
  type DrivenClock,
} from '@ferretry/kernel/testing';
import type { AgendaFerretsContext } from '../../../contract/index.ts';
import asksDaemon from '../../../daemon/index.ts';
import { AsksRulesFile } from '../../../contract/rules.ts';
import { AsksDbFile } from '../../../contract/v2/state.ts';
import manifest from '../../../manifest.ts';
import { vaultLikeRedaction } from './vault-like-scope.ts';

/** Asks' kernel state port over a real home folder, as the daemon opens it (`<home>/state/asks/`): the one database. */
const asksStateAt = (home: string) =>
  state.createStatePort({ home, pluginId: 'asks', files: [AsksDbFile, AsksRulesFile], fs: state.createNodeHostFs() });

const FERRET_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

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
  has: async id => FERRET_ID.test(id),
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
  // The v2 store's worker thread, granted its one sqlite file the way the host grants it; ended with the half.
  const started: { terminate(): Promise<void> }[] = [];
  // Its database code runs in this thread (as the test host does): a thread costs ~100 ms to start; what a thread alone shows is proven in the kernel's integration tier.
  const threads = inThreadDatabases(bunWorkers());
  // Ended workers are not started again: to the database client a terminated worker is a dead one, so it opens another at once, and
  // that one would hold the file (and the removed home) after the half has stopped.
  let stopping = false;
  const nothing = {
    post: () => undefined,
    onMessage: () => () => undefined,
    onExit: () => () => undefined,
    terminate: async () => undefined,
  };
  const workers = workersFor(
    {
      start: (url, startOptions) => {
        if (stopping) return nothing;
        const handle = threads.start(url, startOptions);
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
    // No secrets here: nothing is masked, but the scope keeps the real Vault's 64 KiB rule on a synchronous text.
    redaction: vaultLikeRedaction(),
    state: tracked,
    jobs: { add: (job: JobSpec) => jobs.push(job) },
    events: { publish: (event: { name: string }, payload: unknown) => events.push({ name: event.name, payload }) },
    lifecycle: { onStop: (stop: () => void | Promise<void>) => stops.push(stop) },
    retention: new FakeRetention().portFor('asks'),
  } as unknown as KernelPorts;
  const build = asksDaemon.build;
  if (build === undefined) throw new Error('the Asks daemon half has no build');
  const half = build({ manifest, needs: { gate: new FakeGate() }, uses: {}, kernel, hooks } as never) as unknown as {
    readonly routes: Readonly<Record<string, RouteHandler>>;
    readonly provides: { readonly asksV2: unknown };
  };
  type AsksV2 = import('../../../contract/v2/index.ts').AsksApiV2;
  /** Stops the half as the host does (its index job is waited for, its worker is ended) and leaves the home on disk. */
  const stop = async (): Promise<void> => {
    for (const each of stops.splice(0)) await each();
    stopping = true;
    await Promise.allSettled(started.map(async handle => await handle.terminate()));
    await drain();
  };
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
    /** The jobs the half registered with the kernel, as the kernel would run them. */
    jobs: jobs as readonly JobSpec[],
    /** The one sqlite file the half's store opens, for a test that looks at it from outside. */
    databasePath: () => stored.sqliteGrant(AsksDbFile).path,
    asksV2For,
    stop,
    restart: async () => {
      await stop();
      return asksHalf(providers, { home });
    },
    async call(
      key: string,
      params: Readonly<Record<string, string>>,
      body?: unknown,
      standing: CallStanding = ownerStanding(),
      governance?: CallerGovernance,
      query: Readonly<Record<string, string>> = {},
    ): Promise<Answered> {
      // The topic object's routes are the Topics plugin's to mount, from its own view: they answer only in a case that runs it.
      const mounted: Readonly<Record<string, RouteHandler>> =
        providers['topics.live:topics'] === undefined ? {} : (asksV2For('topics').topicRoutes ?? {});
      const handler = half.routes[key] ?? mounted[key];
      if (handler === undefined) throw new Error(`no handler for ${key}`);
      const [method, path] = key.split(' ') as [string, string];
      const request: ApiRequest = {
        method,
        path,
        query: new Map(Object.entries(query).map(([name, value]) => [name, [value]])),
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
      await stop();
      closed = true;
      await rm(home, { recursive: true, force: true });
    },
  };
}
