import { createHash, randomUUID } from 'node:crypto';
import { ApiError, type StatePort } from '@ferretry/kernel/contract';
import type { ClaimFreshStepUp } from '@ferretry/core-gate/contract';
import { STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import { WORKER_PROXY_APPROVALS, type PoolEntry, type ProxiesFile } from '../../contract/index.ts';

type Approval = { worker: string; proxy: string; entry: PoolEntry };
type Worker = { readonly id: string; readonly name: string; readonly platform: string };
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Daemon-owned consent records. YAML cannot create one. Changes destroy records, including across a later restore. */
export class WorkerProxyApprovals {
  private approvals: Approval[] = [];
  private previous: ProxiesFile;
  private revision = randomUUID();
  private readonly listeners = new Set<() => void>();
  private readonly removed = new Set<string>();
  private readonly loaded: Promise<void>;
  private writes = Promise.resolve();

  constructor(
    private readonly ports: {
      readonly file: () => ProxiesFile;
      readonly workers: () => Promise<readonly Worker[]>;
      readonly state: Pick<StatePort, 'read' | 'write'>;
    },
  ) {
    this.previous = ports.file();
    this.loaded = (async () => {
      const read = await ports.state.read(WORKER_PROXY_APPROVALS);
      if (!read.ok) throw new Error('The worker approvals could not be read; check Settings › Proxies.');
      this.approvals = (read.value ?? []).filter(one => same(this.previous.pool[one.proxy], one.entry));
    })();
    void this.loaded.catch(() => undefined);
  }

  stamp(): () => boolean {
    const revision = this.revision;
    return () => revision === this.revision;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Invalidate synchronously, before any async persistence, audit, secret read or new launch can continue. */
  changed(reset = false): void {
    const current = this.ports.file();
    const before = this.previous;
    this.previous = current;
    this.revision = randomUUID();
    this.writes = this.writes.then(async () => {
      await this.loaded;
      this.approvals = this.approvals.filter(
        one =>
          !reset && same(before.pool[one.proxy], current.pool[one.proxy]) && same(one.entry, current.pool[one.proxy]),
      );
      await this.ports.state.write(WORKER_PROXY_APPROVALS, this.approvals);
    });
    void this.writes.catch(() => undefined);
    for (const listener of this.listeners) listener();
  }

  removedWorker(worker: string): void {
    this.removed.add(worker);
    this.revision = randomUUID();
    this.writes = this.writes.then(async () => {
      await this.loaded;
      this.approvals = this.approvals.filter(one => one.worker !== worker);
      await this.ports.state.write(WORKER_PROXY_APPROVALS, this.approvals);
    });
    void this.writes.catch(() => undefined);
    for (const listener of this.listeners) listener();
  }

  async stop(): Promise<void> {
    this.changed();
    await this.writes;
  }

  async pair(worker: string, proxy: string) {
    await this.loaded;
    await this.writes;
    const workers = await this.ports.workers();
    const found = workers.find(one => one.id === worker && one.platform === 'worker');
    const pool = this.ports.file().pool;
    const entry = Object.hasOwn(pool, proxy) ? pool[proxy] : undefined;
    if (found === undefined || entry === undefined || this.removed.has(worker))
      throw new ApiError(409, 'Choose a current worker and proxy in Settings › Proxies.', 'proxy_pair_missing');
    const revision = this.revision;
    const subject = `wp_${createHash('sha256')
      .update(JSON.stringify([revision, worker, proxy, entry]))
      .digest('hex')}:${JSON.stringify([found.name, proxy])}`;
    const approved =
      entry.username === undefined ||
      this.approvals.some(one => one.worker === worker && one.proxy === proxy && same(one.entry, entry));
    return {
      subject,
      entry,
      approved,
      valid: () =>
        revision === this.revision && !this.removed.has(worker) && same(this.ports.file().pool[proxy], entry),
    };
  }

  async approve(worker: string, proxy: string, claim?: ClaimFreshStepUp): Promise<string | undefined> {
    const pair = await this.pair(worker, proxy);
    if (claim?.(STEP_UP_ACTS.approveWorkerProxy, pair.subject) !== true) return pair.subject;
    if (!pair.valid())
      throw new ApiError(409, 'The proxy changed; approve it again in Settings › Proxies.', 'proxy_changed');
    // Share the persistence queue with revocations: a slower approval write must never overwrite a later deletion.
    const write = this.writes.then(async () => {
      if (!pair.valid())
        throw new ApiError(409, 'The proxy changed during approval; approve it again.', 'proxy_changed');
      const next = [
        ...this.approvals.filter(one => one.worker !== worker || one.proxy !== proxy),
        { worker, proxy, entry: pair.entry },
      ];
      await this.ports.state.write(WORKER_PROXY_APPROVALS, next);
      if (!pair.valid())
        throw new ApiError(409, 'The proxy changed during approval; approve it again.', 'proxy_changed');
      this.approvals = next;
      this.revision = randomUUID();
      for (const listener of this.listeners) listener();
    });
    this.writes = write.catch(() => undefined);
    await write;
    return undefined;
  }

  async remove(worker: string): Promise<void> {
    this.removedWorker(worker);
    await this.writes;
    this.removed.delete(worker);
  }

  async view() {
    await this.loaded;
    await this.writes;
    return (await this.ports.workers())
      .filter(one => one.platform === 'worker')
      .map(one => ({
        id: one.id,
        name: one.name,
        approved: this.approvals
          .filter(pair => pair.worker === one.id && same(this.ports.file().pool[pair.proxy], pair.entry))
          .map(pair => pair.proxy),
      }));
  }
}
