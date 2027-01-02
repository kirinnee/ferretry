import type { AskFull, AskId, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { Admission, ApiRequest, Clock, WorkersPort } from '@ferretry/kernel/contract';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import type { BoardApi, Task, TaskId, TriageRecord } from '../../../contract/index.ts';
import { SILENT_WRITE_MS, WRITE_AGAIN_MS } from '../../../daemon/adapters/store/lazy-db.ts';
import daemon from '../../../daemon/index.ts';
import { boardTestDb } from '../../support/board-db-rig.ts';

/**
 * The ferrets of the tests: a ferret nobody started is a person's own, so it is interactive and hears the Board for itself (the hearing rule);
 * one that another ferret started is automatic unless a row says otherwise.
 */
export class PersonsFerrets extends FakeFerrets {
  override add(summary: Parameters<FakeFerrets['add']>[0]): ReturnType<FakeFerrets['add']> {
    return super.add({ ...(summary.parent === undefined ? { mode: 'interactive' as const } : {}), ...summary });
  }
}

/**
 * Board's daemon half over the test host, with the Asks and Ferrets fakes. The host's stand-in admission refuses a
 * ferret on an `operator` route, which Gate does not, so these tests bring a gate of their own: it admits everyone
 * and stands the caller in Gate's own fields (`actor`, `credential`), read from the `x-test-caller` header.
 */
const gate: Admission = {
  admit: input => {
    const header = input.request.headers.get('x-test-caller') ?? (input.table === 'tool' ? 'ferret:f1' : 'owner');
    const [kind, id = ''] = header.split(':');
    const standing =
      kind === 'ferret'
        ? { actor: `ferret:${id}`, credential: { kind: 'authenticated', tokenClass: 'ferret', ferret: id } }
        : kind === 'device'
          ? {
              actor: `device:${id}`,
              credential: { kind: 'authenticated', tokenClass: 'device', principal: input.request.principal },
            }
          : { actor: 'admin-cli', credential: { kind: 'authenticated', tokenClass: 'admin' } };
    return { outcome: 'admitted', standing, actor: kind === 'ferret' ? 'ferret' : 'owner-tools' } as never;
  },
  admitMember: () => {
    throw new Error('Board has no member routes');
  },
  readmit: (_request: ApiRequest) => true,
  inventory: (_request, entries) => entries,
};

/** The daemon identity the test host stands in, as the kernel's identity port will give it. */
export const TEST_IDENTITY = {
  daemonId: 'fy_daemon_test0000000000000000000000000000000000000',
  daemonName: 'test-host',
};

export const as = (caller: string) => ({ 'x-test-caller': caller });

/**
 * The clock the board's half gets here: the test's own, but a REST OF THE CARD DATABASE ENDS BY ITSELF. A call that ran out rests half a second and asks
 * again, and a test's clock stands until the test moves it, so that rest had no end where a test moved the clock once and then waited for an answer. A
 * rest up to the program's own (`WRITE_AGAIN_MS`) now ends when the test moves the clock or after the same time on the real one, whichever is first.
 * Every longer sleep is a pause the daemon takes on purpose, and stays the test's to move.
 *
 * A rest that ends by itself does NOT move the test's clock: whoever rests "until 10 s are over" sees no time go by. So such rests in a row, on a clock
 * that stands, end after `standsMs` of real time (as long as the program itself asks a silent thread) with an error that says so, and never turn for ever.
 */
export const restsOnRealTime = (
  clock: Clock,
  standsMs: number = SILENT_WRITE_MS,
): { readonly clock: Clock; readonly end: () => void; readonly resting: () => number } => {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  /** The rests in a row that ended by themselves while the test's clock stood at `at`. */
  let row: { readonly at: number; readonly since: number; last: number } | undefined;
  const sleep: Clock['sleep'] = async (ms, signal) => {
    if (ms <= 0 || ms > WRITE_AGAIN_MS) return await clock.sleep(ms, signal);
    signal?.throwIfAborted();
    const at = clock.nowMs();
    const began = performance.now();
    if (row === undefined || row.at !== at || began - row.last > WRITE_AGAIN_MS)
      row = { at, since: began, last: began };
    const mine = row;
    if (began - mine.since >= standsMs)
      throw new Error(`the board rested for ${String(standsMs)} ms while the test's clock stood still: move the clock`);
    await new Promise<void>((resolve, reject) => {
      const over = (then: () => void): void => {
        clearTimeout(timer);
        timers.delete(timer);
        cancel();
        signal?.removeEventListener('abort', stopped);
        then();
      };
      const stopped = (): void => over(() => reject(signal?.reason));
      const cancel = clock.after(ms, () => over(resolve));
      const timer = setTimeout(() => {
        mine.last = performance.now();
        over(resolve);
      }, ms);
      timers.add(timer);
      signal?.addEventListener('abort', stopped, { once: true });
    });
  };
  return {
    clock: { ...clock, sleep },
    end: () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
    resting: () => timers.size,
  };
};

/** How long a leap of the test's clock waits for one answer of a database, in real time: a thread that says nothing for that long is silent, and time goes on. */
const ANSWER_MS = 1_000;

/**
 * The databases of a world, and whether they have answered. A test that moves its clock by an hour fires every timer in one go: a database asked in the
 * middle of it had no real moment to answer, was taken for stuck, and its next try lay behind the leap, on a clock nobody moved any more (the daemon's stop
 * waited for that write). So a leap waits, between two timers, until what was asked is answered.
 */
export const databasesOf = (answerMs: number = ANSWER_MS) => {
  /** One entry for each opening and each call that has no answer yet. */
  const waiting = new Set<object>();
  const over = (workers: WorkersPort): WorkersPort => ({
    ...workers,
    start: (url, options) => {
      const handle = workers.start(url, options);
      const opening = {};
      const asked = new Map<number, object>();
      waiting.add(opening);
      handle.onMessage(message => {
        waiting.delete(opening);
        const { id } = message as { id?: number };
        const call = id === undefined ? undefined : asked.get(id);
        if (id === undefined || call === undefined) return;
        asked.delete(id);
        waiting.delete(call);
      });
      handle.onExit(() => {
        waiting.delete(opening);
        for (const call of asked.values()) waiting.delete(call);
        asked.clear();
      });
      return {
        ...handle,
        post: (message, transfer) => {
          const { id } = message as { id?: number };
          if (id !== undefined) {
            const call = {};
            asked.set(id, call);
            waiting.add(call);
          }
          handle.post(message, transfer);
        },
      };
    },
  });
  const turn = async (): Promise<void> => await new Promise<void>(resolve => void setImmediate(resolve));
  /** One turn of the loop, for what a timer has just begun, and then until every database has answered or was silent for `answerMs`. */
  const answered = async (): Promise<void> => {
    await turn();
    const until = performance.now() + answerMs;
    for (let turns = 0; waiting.size > 0; turns += 1) {
      if (performance.now() >= until) {
        waiting.clear();
        return;
      }
      if (turns < 20) await turn();
      else await Bun.sleep(1);
    }
  };
  return { over, answered };
};

/** A job the half registered with the kernel, as the kernel would run it: `run` takes the stop signal. */
export interface TakenJob {
  readonly id: string;
  readonly run: (signal: AbortSignal) => Promise<void>;
}

export const boot = async (
  options: {
    uses?: Record<string, unknown>;
    spawn?: Parameters<typeof testHost>[0]['spawn'];
    /** The owner's home as the kernel names it, and the directories `kernel.paths.checkDirectory` accepts (path asked → real path). */
    ownerHome?: string;
    directories?: Readonly<Record<string, string>>;
    /** The machine's asks (one store shared by every view); a fresh in-memory one when omitted. */
    store?: StubAsksV2Store;
    /** Wraps the board's own view of Asks (to count or fail calls); the plain view when omitted. */
    through?: (view: AsksApiV2) => AsksApiV2;
    /** The REAL Ferrets half (and the plugins and fakes it needs) in place of the fake: its routes, its lineage, its hooks. */
    realFerrets?: { readonly plugins: readonly never[]; readonly fakes: Record<string, unknown> };
    /** The settings files of the machine, by name; the shipped defaults when omitted. */
    config?: Readonly<Record<string, unknown>>;
    clock?: Parameters<typeof testHost>[0]['clock'];
    /** The plugins of the machine and whether each is on; only the ones under test when omitted. */
    pluginInventory?: Parameters<typeof testHost>[0]['pluginInventory'];
    /** The card database of an earlier boot: the daemon starts again over what is stored. */
    cards?: ReturnType<typeof boardTestDb>;
  } = {},
) => {
  const asks = options.store ?? new StubAsksV2Store();
  /** The board's own view of Asks, the caller id its `apply` hook is registered under. */
  const boardView = options.through?.(asks.view('board')) ?? asks.view('board');
  const ferrets = new PersonsFerrets();
  ferrets.add({ id: ferretId('f1') });
  const databases = databasesOf();
  const clock = options.clock ?? fixedClock();
  const before = clock.between;
  clock.between = async () => {
    await before?.();
    await databases.answered();
  };
  /** The same plugin, its databases among those a leap of the clock waits for. */
  const heard = (plugin: { readonly build?: (ctx: never) => unknown }): never => {
    const { build } = plugin;
    if (build === undefined) return plugin as never;
    return {
      ...plugin,
      build: (ctx: { readonly kernel: { readonly workers: WorkersPort } }) =>
        build({ ...ctx, kernel: { ...ctx.kernel, workers: databases.over(ctx.kernel.workers) } } as never),
    } as never;
  };
  // The half is captured as it is built, so a test can call the `apply` the task source hands Asks.
  const taken: { half?: { hooks: Record<string, unknown> } } = {};
  // The jobs the half registers, so a test can run one with a signal of its own.
  const jobs = new Map<string, TakenJob>();
  // The cards are in a sqlite file on a worker thread, which the test host does not start: give it real ones.
  const cards = options.cards ?? boardTestDb();
  const { workers: realWorkers, store, db } = cards;
  // A test can make the card database refuse a write (the disk is full): the worker answers a typed failure, as a real one would.
  let refuse: ((mutation: string) => boolean) | null = null;
  // A test can make the card database go away right AFTER a write committed: the write is stored, what follows it fails.
  const outage = { armed: false, down: false };
  const workers: typeof realWorkers = {
    start: (url, startOptions) => {
      const handle = realWorkers.start(url, startOptions);
      const listeners = new Set<(message: unknown) => void>();
      return {
        ...handle,
        onMessage: listener => {
          listeners.add(listener);
          const cancel = handle.onMessage(listener);
          return () => {
            listeners.delete(listener);
            cancel();
          };
        },
        post: (message, transfer) => {
          const request = message as { op?: string; id?: number; mutation?: unknown };
          if (request.op === 'mutate' && refuse?.(JSON.stringify(request.mutation)) === true) {
            for (const listener of listeners)
              listener({
                kind: 'answer',
                id: request.id,
                ok: false,
                failure: { kind: 'failed', message: 'the disk is full' },
              });
            return;
          }
          if (outage.down && request.op === 'read') {
            for (const listener of listeners)
              listener({
                kind: 'answer',
                id: request.id,
                ok: false,
                failure: { kind: 'failed', message: 'the disk went away' },
              });
            return;
          }
          handle.post(message, transfer);
          if (outage.armed && request.op === 'mutate') {
            outage.armed = false;
            outage.down = true;
          }
        },
      };
    },
  };
  const capturing = {
    ...daemon,
    build: (ctx: never) => {
      // The kernel's identity port (DECISIONS-1 #1) is not on the test host yet: the daemon id it will carry.
      const { kernel } = ctx as {
        kernel: {
          clock: Clock;
          jobs: { add: (job: TakenJob) => void };
          lifecycle: { onStop: (stop: () => void) => void };
        };
      };
      const rests = restsOnRealTime(kernel.clock);
      kernel.lifecycle.onStop(rests.end);
      const withIdentity = {
        ...(ctx as object),
        kernel: {
          ...kernel,
          identity: TEST_IDENTITY,
          workers: databases.over(workers),
          clock: rests.clock,
          jobs: {
            ...kernel.jobs,
            add: (job: TakenJob) => {
              jobs.set(job.id, job);
              kernel.jobs.add(job);
            },
          },
        },
      };
      const half = (daemon.build as (ctx: never) => unknown)(withIdentity as never);
      taken.half = half as never;
      return half;
    },
  } as typeof daemon;
  const host = await testHost({
    plugins: [...(options.realFerrets?.plugins ?? []).map(heard), capturing],
    fakes: { asks: boardView, ...(options.realFerrets === undefined ? { ferrets } : options.realFerrets.fakes) },
    gate,
    ...(options.uses === undefined ? {} : { uses: options.uses }),
    ...(options.config === undefined ? {} : { config: options.config }),
    clock,
    ...(options.spawn === undefined ? {} : { spawn: options.spawn }),
    ...(options.pluginInventory === undefined ? {} : { pluginInventory: options.pluginInventory }),
    ...(options.ownerHome === undefined ? {} : { ownerHome: options.ownerHome }),
    ...(options.directories === undefined ? {} : { directories: options.directories }),
  });
  /** The Agenda's view: the transport that speaks for the owner (`by: 'host'`), like the app's answer route. */
  const agenda = asks.view('agenda');
  let requests = 0;
  /** The owner answers an ask with a choice (and words), or, with no choice, a plain Got it. Resolves once the board's `apply` ran; throws the refusal otherwise. */
  const ownerAnswer = async (
    ask: string,
    choice: string | undefined,
    text?: string,
    by = 'host',
    /** The app's own key for the click: sent again on a retry, so the answer keeps its id. */
    requestId?: string,
    /** The version of the item that was read: a yes that gives a right is refused without it. */
    version?: number,
  ): Promise<void> => {
    requests += 1;
    await agenda.answer(
      ask as AskId,
      choice === undefined
        ? { effect: 'done', ...(text === undefined ? {} : { text }) }
        : {
            effect: 'choose',
            choice,
            ...(text === undefined ? {} : { text }),
            ...(version === undefined ? {} : { version }),
          },
      { requestId: requestId ?? `owner-${String(requests)}`, by },
    );
  };
  /** Makes the card database refuse every write whose statements the predicate accepts (all of them with no predicate); `null` ends it. */
  const refuseWrites = (when: ((mutation: string) => boolean) | null = () => true): void => {
    refuse = when;
  };
  /** The card database commits the NEXT write and then refuses every read until `restoreReads()`: the outcome of that write is unknown to its caller. */
  const failReadsAfterNextCommit = (): void => {
    outage.armed = true;
  };
  const restoreReads = (): void => {
    outage.armed = false;
    outage.down = false;
  };
  /** Every ask in the store (open or not), in raise order. */
  const everyAsk = (): readonly AskFull[] => [...asks.asks.values()].map(held => held.full);
  /** The open asks the board raised for gates and lane proposals. */
  const openAsks = (): readonly AskFull[] => everyAsk().filter(ask => ask.state === 'open');
  /** Calls one of the half's observe hooks as the kernel would (`turn.ended`, `ferret.started`). */
  const observe = async (hook: string, payload: unknown) =>
    await (taken.half?.hooks[hook] as ((payload: unknown) => Promise<void>) | undefined)?.(payload);
  /** What one of the half's contribute hooks answers (`search.sources`, `sitrep.lines`). */
  const contribution = (hook: string): unknown => (taken.half?.hooks[hook] as (() => unknown) | undefined)?.();
  // `store` reads and writes the same file the daemon half's own store does: a test seeds cards through it.
  return {
    asks,
    ferrets,
    host,
    ownerAnswer,
    everyAsk,
    openAsks,
    observe,
    contribution,
    jobs,
    /** What the half gives other plugins (`provides.board`): a test calls it as Loops does. */
    board: () => (taken.half as unknown as { provides: { board: BoardApi } }).provides.board,
    store,
    db,
    cards,
    refuseWrites,
    failReadsAfterNextCommit,
    restoreReads,
  };
};

/** Makes a task as the owner; a refusal fails the test with the daemon's own words. */
export const makeTask = async (host: Awaited<ReturnType<typeof boot>>['host'], extra: Record<string, unknown> = {}) => {
  const made = await host.request('POST', '/v1/board/tasks', { body: { ...NEW_TASK, ...extra }, headers: as('owner') });
  if (made.status !== 200) throw new Error(`creating a card was refused (${String(made.status)}): ${made.body}`);
  return made.json<{ task: { id: string; title: string; laneId: string } }>().task;
};

/**
 * A task as a build of before triaged it: with something unknown that blocks it, and still a make task. A triage refuses that now (it is a Discovery
 * first), but such tasks stand on real boards and go on as they are. `scoping`: the child that was made for it, which it waits for.
 */
export const triagedBefore = async (
  store: Awaited<ReturnType<typeof boot>>['store'],
  id: string,
  record: TriageRecord,
  { stage = 'discovery', scoping }: { readonly stage?: 'triage' | 'discovery'; readonly scoping?: string } = {},
): Promise<void> => {
  const change = async (of: string, next: (task: Task) => Partial<Task>): Promise<void> => {
    await store.write(of as TaskId, async current => ({
      task: { ...(current as Task), ...next(current as Task) },
      result: undefined,
    }));
  };
  await change(id, task => ({
    work: {
      ...task.work,
      kind: record.kind,
      stage,
      triage: record,
      discovery: { outcome: null, assumptions: record.assumptions.map(each => ({ ...each, status: 'open' as const })) },
      ...(scoping === undefined ? {} : { made: [scoping as TaskId] }),
    },
    ...(scoping === undefined
      ? {}
      : { dependsOn: [{ task: { id: scoping as TaskId }, until: 'done-after' as const, since: task.createdAt }] }),
  }));
  if (scoping !== undefined)
    await change(scoping, task => ({
      work: { ...task.work, kind: 'find-out', origin: { kind: 'scoping', of: id as TaskId } },
    }));
};

export const NEW_TASK = {
  kind: 'feature',
  title: 'Badge colour',
  assignee: 'f1',
  ask: { text: 'Make the badge green.', source: 'owner' },
};
