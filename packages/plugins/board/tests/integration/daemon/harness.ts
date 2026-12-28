import type { AskFull, AskId, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { Admission, ApiRequest } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import type { BoardApi, Task, TaskId, TriageRecord } from '../../../contract/index.ts';
import daemon from '../../../daemon/index.ts';
import { boardTestDb } from '../../support/board-db-rig.ts';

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
    /** The card database of an earlier boot: the daemon starts again over what is stored. */
    cards?: ReturnType<typeof boardTestDb>;
  } = {},
) => {
  const asks = options.store ?? new StubAsksV2Store();
  /** The board's own view of Asks, the caller id its `apply` hook is registered under. */
  const boardView = options.through?.(asks.view('board')) ?? asks.view('board');
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1') });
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
      const kernel = (ctx as { kernel: { jobs: { add: (job: TakenJob) => void } } }).kernel;
      const withIdentity = {
        ...(ctx as object),
        kernel: {
          ...kernel,
          identity: TEST_IDENTITY,
          workers,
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
    plugins: [...(options.realFerrets?.plugins ?? []), capturing],
    fakes: { asks: boardView, ...(options.realFerrets === undefined ? { ferrets } : options.realFerrets.fakes) },
    gate,
    ...(options.uses === undefined ? {} : { uses: options.uses }),
    ...(options.config === undefined ? {} : { config: options.config }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.spawn === undefined ? {} : { spawn: options.spawn }),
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
