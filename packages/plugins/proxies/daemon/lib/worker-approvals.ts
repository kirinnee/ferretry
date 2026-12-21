import { createHash, randomUUID } from 'node:crypto';
import { ApiError } from '@ferretry/kernel/contract';
import type { ClaimFreshStepUp } from '@ferretry/core-gate/contract';
import { STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import type { SealedDocumentHandle } from '@ferretry/core-vault/contract';
import { WorkerProxyRecordsSchema, type ProxiesFile } from '../../contract/index.ts';

const APPROVALS_MAX_BYTES = 128 * 1024;

type Approval = (typeof WorkerProxyRecordsSchema)['_output'][number];
type Worker = { readonly id: string; readonly name: string; readonly platform: string; readonly createdAt: string };
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Daemon-owned consent records. YAML cannot create one. Changes destroy records, including across a later restore. */
export class WorkerProxyApprovals {
  private approvals: Approval[] = [];
  private problem: string | undefined;
  private previous: ProxiesFile;
  private revision = randomUUID();
  private readonly listeners = new Set<() => void>();
  private readonly removed = new Set<string>();
  private readonly loaded: Promise<void>;
  /** The tail of the write queue. It never rejects: one failed write must not stop the next from being tried. */
  private writes: Promise<void> = Promise.resolve();
  /** A save failed and nothing since has reached storage: the stored record may still hold consent that memory dropped. */
  private unresolved = false;

  constructor(
    private readonly ports: {
      readonly file: () => ProxiesFile;
      readonly workers: () => Promise<readonly Worker[]>;
      readonly document: Pick<SealedDocumentHandle, 'get' | 'put'>;
      readonly now: () => string;
    },
  ) {
    this.previous = ports.file();
    this.loaded = (async () => {
      try {
        const read = await ports.document.get('approvals');
        if (read === undefined || Buffer.byteLength(read) > APPROVALS_MAX_BYTES) throw new Error('missing or oversize');
        const records = WorkerProxyRecordsSchema.parse(JSON.parse(read));
        this.approvals = records.filter(one => same(this.previous.pool[one.proxy], one.entry));
      } catch {
        this.problem =
          'Worker approvals are missing or could not be opened. No proxy sign-in is approved; check Settings › Proxies.';
      }
    })();
    void this.loaded.catch(() => undefined);
  }

  sentence(): string | undefined {
    return this.problem;
  }

  private async save(next: Approval[]): Promise<void> {
    try {
      const encoded = JSON.stringify(next);
      if (Buffer.byteLength(encoded) > APPROVALS_MAX_BYTES) throw new Error('approval record is full');
      await this.ports.document.put('approvals', encoded);
      this.problem = undefined;
      this.unresolved = false;
    } catch {
      this.approvals = [];
      this.unresolved = true;
      this.problem = 'Worker approvals could not be saved. No proxy sign-in is approved; check Settings › Proxies.';
      // Consent was just cleared: a launch that already resolved an approved pair must not send its sign-in on the old revision.
      this.revision = randomUUID();
      for (const listener of this.listeners) listener();
      throw new Error(this.problem);
    }
  }

  /**
   * Runs one persistence step after every earlier one, whatever became of them. The caller gets this step's own result; the
   * queue itself only moves on. While an earlier save is unresolved the step first tries to write what memory holds (nothing
   * is approved after a failure), so a later success also lands the earlier invalidation.
   */
  private enqueue<T>(step: () => Promise<T>): Promise<T> {
    const run = this.writes.then(async () => {
      await this.loaded;
      if (this.unresolved) await this.save(this.approvals).catch(() => undefined);
      return await step();
    });
    this.writes = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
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
    void this.enqueue(async () => {
      this.approvals = this.approvals.filter(
        one =>
          !reset && same(before.pool[one.proxy], current.pool[one.proxy]) && same(one.entry, current.pool[one.proxy]),
      );
      await this.save(this.approvals);
    }).catch(() => undefined);
    for (const listener of this.listeners) listener();
  }

  /** Invalidates at once; the returned promise is THIS withdrawal's own write (it rejects when this write failed). */
  removedWorker(worker: string): Promise<void> {
    this.removed.add(worker);
    this.revision = randomUUID();
    const written = this.enqueue(async () => {
      this.approvals = this.approvals.filter(one => one.worker !== worker);
      await this.save(this.approvals);
    });
    // A caller that does not wait still must not leave an unhandled rejection; the sentence is already on `sentence()`.
    void written.catch(() => undefined);
    for (const listener of this.listeners) listener();
    return written;
  }

  async stop(): Promise<void> {
    this.revision = randomUUID();
    for (const listener of this.listeners) listener();
    await this.writes;
    // One last try for an invalidation an earlier failure left only in memory.
    if (this.unresolved) await this.enqueue(async () => undefined);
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
      this.approvals.some(
        one =>
          one.worker === worker &&
          one.workerCreatedAt === found.createdAt &&
          one.proxy === proxy &&
          same(one.entry, entry),
      );
    return {
      subject,
      workerCreatedAt: found.createdAt,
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
    await this.enqueue(async () => {
      if (!pair.valid())
        throw new ApiError(409, 'The proxy changed during approval; approve it again.', 'proxy_changed');
      const next = WorkerProxyRecordsSchema.parse([
        ...this.approvals.filter(one => one.worker !== worker || one.proxy !== proxy),
        {
          worker,
          proxy,
          entry: pair.entry,
          approvalId: randomUUID(),
          approvedAt: this.ports.now(),
          workerCreatedAt: pair.workerCreatedAt,
        },
      ]);
      await this.save(next);
      if (!pair.valid())
        throw new ApiError(409, 'The proxy changed during approval; approve it again.', 'proxy_changed');
      this.approvals = next;
      this.revision = randomUUID();
      for (const listener of this.listeners) listener();
    });
    return undefined;
  }

  async remove(worker: string): Promise<void> {
    try {
      await this.removedWorker(worker);
    } finally {
      this.removed.delete(worker);
    }
  }

  async view() {
    await this.loaded;
    await this.writes.catch(() => undefined);
    return (await this.ports.workers())
      .filter(one => one.platform === 'worker')
      .map(one => ({
        id: one.id,
        name: one.name,
        approved: this.approvals
          .filter(
            pair =>
              pair.worker === one.id &&
              pair.workerCreatedAt === one.createdAt &&
              same(this.ports.file().pool[pair.proxy], pair.entry),
          )
          .map(pair => pair.proxy),
      }));
  }
}
