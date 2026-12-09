/**
 * Type-level tests for the CORE-0 contract stubs: compiled by `tsc --noEmit`, never run. Each `@ts-expect-error` must stay
 * an error; if a case starts compiling, tsc fails on the unused directive. Every new field is OPTIONAL: the plain
 * declarations at the top must keep compiling unchanged.
 */
import type {
  Archivable,
  BoundedCache,
  BoundedCacheLimits,
  BoundedCacheOptions,
  FindCursor,
  FindPage,
  FindQuery,
  FindableDecl,
  KernelPorts,
  Pacer,
  PacerGrant,
  PluginInventory,
  RetentionFile,
  RouteDescriptor,
  FencedPath,
  RootHandle,
  RootReadLimits,
  RootTail,
  SpawnOptions,
  SpawnPort,
  SpawnResult,
  StateFileDef,
  TailImplementation,
  WorkerStartOptions,
} from '../../contract/index.ts';
import { defineState, PROTOCOL } from '../../contract/index.ts';
import type { Instant } from '@ferretry/std';
import type { Manifest } from '../../manifest/index.ts';

// ─── Zero runtime change: the old shapes still compile. ──────────────────────────────────────────────────────────────
export const oldSpawn: SpawnOptions = { timeout: undefined };
export const oldWorker: WorkerStartOptions = {};
export const oldState: StateFileDef = defineState({ name: 'cards', path: 'cards/*.json', store: 'json', format: 1 });
export const oldInventory: PluginInventory = { protocol: PROTOCOL, plugins: [] };
declare const route: RouteDescriptor;
declare const manifest: Manifest;

// ─── Find ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const cursor: FindCursor = { epoch: 3, key: 'k' };
export const query: FindQuery = { kind: 'ferret', state: 'archived', limit: 50, cursor };
declare const page: FindPage;
export const late: boolean = page.freshness.late;
export const asOf: Instant = page.freshness.asOf;

const findable: FindableDecl = {
  kind: 'ferret',
  noun: { singular: 'ferret', plural: 'ferrets' },
  index: { table: 'find_ferret', sortKey: 'ended', columns: [{ name: 'state', type: 'text' }], scopeColumn: 'lineage' },
  minimum: 'authenticated',
  caller: 'any',
  rowScope: 'lineage',
};
export const kept = findable;

// @ts-expect-error a kind with no backing index does not register
export const noIndex: FindableDecl = {
  kind: 'x',
  noun: { singular: 'x', plural: 'xs' },
  minimum: 'none',
  caller: 'any',
  rowScope: 'all',
};

// @ts-expect-error a query's cursor is the (epoch, key) pair, not a bare string
export const badCursor: FindQuery = { kind: 'ferret', cursor: 'abc' };

// @ts-expect-error a row scope is lineage, owner or all
export const badScope: FindableDecl['rowScope'] = 'everyone';

// ─── Pacer ───────────────────────────────────────────────────────────────────────────────────────────────────────────
declare const pacer: Pacer;
const grant: PacerGrant = pacer.ask({ job: 'index-walk' });
if (!grant.run) {
  // A refused slice names how long to wait.
  grant.wait satisfies import('@ferretry/std').Duration;
}
// @ts-expect-error a granted slice carries no wait
export const waitOnRun: PacerGrant = { run: true, wait: 1 };

// ─── BoundedCache ────────────────────────────────────────────────────────────────────────────────────────────────────
export const entriesOnly: BoundedCacheLimits = { maxEntries: 256 };
export const bytesOnly: BoundedCacheLimits = { maxBytes: 4 * 1024 * 1024 };
// @ts-expect-error a cache must declare at least one limit
export const unbounded: BoundedCacheLimits = {};
declare const cache: BoundedCache<string, number>;
export const hit: number | undefined = cache.get('a');
// @ts-expect-error a cache of numbers does not take text
cache.set('a', 'text');
export const sized: BoundedCacheOptions<number> = { limits: { maxBytes: 64 }, sizeOf: value => value * 8 };
export const sizedWrong: BoundedCacheOptions<number> = {
  limits: { maxBytes: 64 },
  // @ts-expect-error sizeOf takes the cache's own value type
  sizeOf: (value: string) => value.length,
};

// ─── Retention ───────────────────────────────────────────────────────────────────────────────────────────────────────
export const retention: RetentionFile = { format: 1, kinds: { ferret: { archiveAfter: undefined } } };
declare const archivable: Archivable;
export const due = archivable.due('archive', undefined as never, 10);
// @ts-expect-error retention knows archive and delete only
export const badAction = archivable.due('purge', undefined as never, 10);

declare const ports: KernelPorts;
export const offered: () => void = ports.retention.offer(archivable);
export const offeredKinds: readonly string[] = ports.retention.kinds();
// @ts-expect-error an offer is an Archivable, not a bare kind
export const badOffer = ports.retention.offer('ferret');

// ─── Idempotency, json state cap, spawn / roots / workers options ───────────────────────────────────────────────────
export const idem: Pick<RouteDescriptor, 'idempotent' | 'naturallyIdempotent'> = {
  idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/asks' },
};
export const natural: Pick<RouteDescriptor, 'idempotent' | 'naturallyIdempotent'> = {
  naturallyIdempotent: 'sets a value; repeating it changes nothing',
};
// @ts-expect-error an idempotent route names the read route a client reconciles with
export const noReconcile: Pick<RouteDescriptor, 'idempotent'> = { idempotent: { via: 'kernel', windowHours: 1 } };
export const routeMark = route.idempotent;

export const capped = defineState({
  name: 'doc',
  path: 'doc.json',
  store: 'json',
  format: 1,
  maxBytes: 4 * 1024 * 1024,
});
export const cappedBytes: number | undefined = capped.maxBytes;

declare const spawn: SpawnPort;
export const cut: Promise<SpawnResult> = spawn.run('git', ['log'], {
  maxBytes: 1024,
  allowTruncated: true,
  timeout: undefined,
});
// @ts-expect-error allowTruncated is an opt-in, never `false`
export const refuse: Parameters<SpawnPort['run']>[2] = { allowTruncated: false };
export const rootLimits: RootReadLimits = { timeout: undefined, allowTruncated: true };
// @ts-expect-error a root read's byte cap is its own limitBytes, not a second name in the limits
export const rootCap: RootReadLimits = { maxBytes: 1024 };
declare const root: RootHandle;
declare const fenced: FencedPath;
export const cutRead: Promise<string> = root.readText(fenced, 1024, rootLimits);
export const cutTail: Promise<RootTail> = root.readTail(fenced, 1024, rootLimits);
export const workerLimits: WorkerStartOptions = { limits: { poolSize: 2, maxResultBytes: 8 * 1024 * 1024 } };
// @ts-expect-error a worker limit names no such thing
export const badLimit: WorkerStartOptions = { limits: { threads: 2 } };

// ─── Manifest fields and the tail half ───────────────────────────────────────────────────────────────────────────────
export const reach: Manifest['agentReach'] = [{ path: 'warden.yaml', holds: 'the warden rules' }];
export const kinds: Manifest['itemKinds'] = [{ kind: 'task', noun: { singular: 'task', plural: 'tasks' } }];
export const sw: Manifest['workSwitch'] = { file: 'agenda.yaml', key: 'mode' };
export const signer: Manifest['signer'] = { records: ['catalog'] };
export const manifestSigner = manifest.signer;
// @ts-expect-error a signer lists record kinds, not a boolean
export const badSigner: Manifest['signer'] = true;

export const tail: TailImplementation<number> = { half: 'tail', plugin: 'codex', translator: 1 };
// @ts-expect-error the tail half is not the daemon half
export const notTail: TailImplementation = { half: 'daemon', plugin: 'codex', translator: 1 };

// ─── The inventory names its wire version ────────────────────────────────────────────────────────────────────────────
export const named: PluginInventory['wireVersion'] = 1;
// @ts-expect-error a wire version is a number
export const textWire: PluginInventory['wireVersion'] = 'one';
