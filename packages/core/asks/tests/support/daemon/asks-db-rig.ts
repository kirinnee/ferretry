/** A real `asks.sqlite` on a real worker thread, wired the way the daemon wires it: the state grant, then the worker. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { bunWorkers, state, systemClock, workersFor } from '@ferretry/kernel/host';
import { inThreadDatabases } from '@ferretry/kernel/testing';
import type { WorkerHandle, WorkersPort } from '@ferretry/kernel/contract';
import { type SnapshotWorkerDb, openWorkerDb } from '@ferretry/kernel/worker-db';
import { AsksDbFile } from '../../../contract/v2/state.ts';
import type { AskLineage } from '../../../contract/v2/index.ts';
import { AsksService, type AsksServiceDeps } from '../../../daemon/lib/service.ts';
import { AsksStore } from '../../../daemon/adapters/store/asks-store.ts';
import { OUTBOX_TRIES } from '../../../daemon/lib/store/outbox-tries.ts';
import { vaultLikeRedaction } from './vault-like-scope.ts';

const ASKS_WORKER_URL = new URL('../../../daemon/workers/asks.worker.ts', import.meta.url);

export interface AsksRig {
  readonly home: string;
  readonly path: string;
  /** Every worker thread started, oldest first. */
  readonly handles: WorkerHandle[];
  readonly published: { answered: { ask: string; answerId: string; raiser: string }[]; changed: { ask: string }[] };
  readonly leads: Map<string, string>;
  /**
   * The values the rig's vault masks, READ AT EVERY USE: push one and what is masked, and the vault's saved-secrets version, change from then on.
   * Every redaction a test builds over the rig should read THIS list (`vaultLikeRedaction(rig.secrets)`), or the service's own index job
   * and the test's would make the index again, each under its own idea of the vault's values.
   */
  readonly secrets: string[];
  db(): SnapshotWorkerDb;
  store(): AsksStore;
  service(): AsksService;
  /** Closes the database (its worker thread ends) and opens the same file again: a restart. */
  restart(): Promise<void>;
  dispose(): Promise<void>;
}

export interface RigOptions {
  readonly home?: string;
  readonly now?: () => string;
  readonly tellers?: ReadonlySet<string>;
  /** How long a raiser's `apply` may take before the answer is refused `source_timeout`. */
  readonly applyDeadlineMs?: number;
  /** Where the service's one-line warnings go. */
  readonly warn?: (message: string) => void;
  /** Milliseconds the database's clock runs ahead of the real one: a lease taken by a killed process has run out by then. */
  readonly clockSkewMs?: number;
  /** A clock the test moves: the database's and the service's `nowMs` read it instead of the real one (leases and retry times follow it). */
  readonly nowMs?: () => number;
  /** The values the rig's vault masks to begin with (see {@link AsksRig.secrets}). */
  readonly secrets?: readonly string[];
  readonly reach?: AsksServiceDeps['reach'];
  readonly nameOf?: AsksServiceDeps['nameOf'];
  /** The service's timers (the apply deadline). Default: {@link inLoopTurns}; a test that needs others passes its own. */
  readonly after?: (ms: number, fn: () => void) => () => void;
  /** Told after each commit that really wrote an outbox row (the daemon kicks the drain job here). */
  readonly wrote?: () => void;
}

/**
 * The service's timers (an apply deadline) count turns of the event loop, ~5 per millisecond of the deadline, instead of waiting real time: a raiser
 * that never answers is given up on after a few hundred turns and one that answers is heard long before. No test waits for a real deadline.
 */
const inLoopTurns = (ms: number, run: () => void): (() => void) => {
  let turns = Math.max(1, Math.floor(ms * 5));
  let live = true;
  const turn = (): void => {
    if (!live) return;
    turns -= 1;
    if (turns <= 0) run();
    else setImmediate(turn);
  };
  setImmediate(turn);
  return () => {
    live = false;
  };
};

export async function asksRig(options: RigOptions = {}): Promise<AsksRig> {
  const home = options.home ?? (await mkdtemp(`${tmpdir()}/fy-asks-db-`));
  const port = state.createStatePort({ home, pluginId: 'asks', fs: state.createMemoryHostFs(), files: [AsksDbFile] });
  const handles: WorkerHandle[] = [];
  // The database code runs in this thread (as the test host's does): a thread costs ~100 ms to start, and what a thread alone shows is proven in the kernel's integration tier.
  const threads = inThreadDatabases(bunWorkers());
  const recording: WorkersPort = {
    start: (url, startOptions) => {
      const handle = threads.start(url, startOptions);
      handles.push(handle);
      return handle;
    },
  };
  const workers = workersFor(recording, () => (def, name) => port.sqliteGrant(def, name));
  const real = systemClock();
  const clock = { ...real, nowMs: () => options.nowMs?.() ?? real.nowMs() + (options.clockSkewMs ?? 0) };
  let tick = 0;
  // Each reading is one second later than the last, so `at` orders asks as a real clock would (and never ties).
  const next = (): string => {
    tick += 1;
    return new Date(Date.parse('2026-12-08T12:00:00.000Z') + tick * 1_000).toISOString();
  };
  const now = options.now ?? next;
  const published: AsksRig['published'] = { answered: [], changed: [] };
  const leads = new Map<string, string>();
  const secrets: string[] = [...(options.secrets ?? [])];
  const lineage: AskLineage = { isLeadOf: async (lead, ferret) => leads.get(ferret) === lead };
  let db: SnapshotWorkerDb | undefined;
  let store: AsksStore | undefined;
  let service: AsksService | undefined;
  const open = async (): Promise<void> => {
    db = await openWorkerDb({ workers, url: ASKS_WORKER_URL, def: AsksDbFile, clock, maxAttempts: OUTBOX_TRIES });
    store = new AsksStore(db, ask => void published.changed.push({ ask }), options.wrote);
    service = new AsksService({
      store,
      // The scope keeps the real Vault's 64 KiB rule on a synchronous text, and masks what `secrets` holds now.
      redaction: vaultLikeRedaction(secrets),
      lineage,
      clock: {
        now,
        nowMs: () => clock.nowMs(),
        after: (ms, fn) => (options.after ?? inLoopTurns)(ms, fn),
        yieldToLoop: () => new Promise<void>(resolve => setImmediate(resolve)),
      },
      publish: {
        answered: payload => void published.answered.push(payload),
        changed: payload => void published.changed.push(payload),
      },
      tellers: options.tellers ?? new Set(['vault', 'accounts', 'board']),
      ...(options.reach === undefined ? {} : { reach: options.reach }),
      ...(options.nameOf === undefined ? {} : { nameOf: options.nameOf }),
      ...(options.applyDeadlineMs === undefined ? {} : { applyDeadlineMs: options.applyDeadlineMs }),
      ...(options.warn === undefined ? {} : { warn: options.warn }),
    });
  };
  await open();
  return {
    home,
    path: port.sqliteGrant(AsksDbFile).path,
    handles,
    published,
    leads,
    secrets,
    db: () => db as SnapshotWorkerDb,
    store: () => store as AsksStore,
    service: () => service as AsksService,
    restart: async () => {
      await db?.close();
      await open();
    },
    dispose: async () => {
      await db?.close();
      if (options.home === undefined) await rm(home, { recursive: true, force: true });
    },
  };
}
