/**
 * THE FENCE (design: machine › Case 6, "Warden itself stuck"): the one rule is NEVER TWO SWEEPS THAT ACT.
 *
 * Every task of the sweep chain runs under a RUN token carried through its awaits (the one `AsyncLocalStorage` of this
 * plugin). A run that stopped making progress is REVOKED: from that instant every port it calls, and every act it tries,
 * refuses ({@link FencedError}); nothing is sent, written or recorded for it. A promise cannot be cancelled, so the old run
 * is left to fall over on its next step, and a NEW run takes its place on a fresh chain (`runtime.ts`).
 *
 * Progress is the ferret-by-ferret, step-by-step kind: every call of a guarded port marks the run alive when it starts
 * and when it settles, on a MONOTONIC clock. A slow sweep over many ferrets is healthy; one that sits in one call for two
 * minutes is stuck.
 *
 * What the token cannot see: work that runs outside a chain task (the dialog look, the stop check's own timer) and the
 * ports a feature builds apart from the sweep's (the stuck ladder's own state, the lead teller). They have no run, so they
 * are never fenced — and never stuck by this rule.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** What a refused port or act throws. Nothing was done. */
export class FencedError extends Error {
  override readonly name = 'FencedError';
  constructor() {
    super('this sweep was replaced by a new one, so it does nothing more');
  }
}

export type RunKind = 'sweep' | 'task';

export interface Run {
  readonly id: number;
  readonly kind: RunKind;
  revoked: boolean;
  settled: boolean;
  /** Monotonic ms of the last sign of life. */
  lastProgressMs: number;
}

export class SweepFence {
  private readonly ambient = new AsyncLocalStorage<Run>();
  private readonly runs = new Set<Run>();
  private readonly wrapped = new WeakMap<object, object>();
  private readonly proxies = new WeakSet<object>();
  private nextId = 1;
  private finishedSweeps = 0;

  constructor(private readonly monotonicMs: () => number) {}

  /** A new run token (the run is not entered yet). */
  begin(kind: RunKind): Run {
    const run: Run = { id: this.nextId++, kind, revoked: false, settled: false, lastProgressMs: this.monotonicMs() };
    this.runs.add(run);
    return run;
  }

  /** Runs `work` as `run`: the token follows every await inside it. A sweep that ends unrevoked counts as a FINISHED sweep. */
  async run<T>(run: Run, work: () => Promise<T>): Promise<T> {
    try {
      return await this.ambient.run(run, async () => await work());
    } finally {
      run.settled = true;
      this.runs.delete(run);
      if (run.kind === 'sweep' && !run.revoked) this.finishedSweeps += 1;
    }
  }

  /** `work` as one task of the chain: its own run token, taken when the task STARTS (a task waiting in the queue is not stuck). */
  wrap<T>(kind: RunKind, work: () => Promise<T>): () => Promise<T> {
    return async () => await this.run(this.begin(kind), work);
  }

  /** Why the run this code is in must do nothing now, or nothing. Code outside any run is never refused. */
  refusal(): string | undefined {
    return this.ambient.getStore()?.revoked === true ? new FencedError().message : undefined;
  }

  /** Marks the ambient run alive. */
  private touch(): void {
    const run = this.ambient.getStore();
    if (run !== undefined && !run.revoked) run.lastProgressMs = this.monotonicMs();
  }

  /** Refuses (throws) inside a revoked run, marks progress inside a live one. */
  private pass(): void {
    if (this.refusal() !== undefined) throw new FencedError();
    this.touch();
  }

  /** The sweeps that are alive but have shown no sign of life for `quietMs`. */
  stuck(quietMs: number): readonly Run[] {
    const now = this.monotonicMs();
    return [...this.runs].filter(run => run.kind === 'sweep' && !run.revoked && now - run.lastProgressMs >= quietMs);
  }

  /** Revokes runs; answers whether EVERY one is now fenced (a run that was already revoked or settled cannot be). */
  revoke(runs: readonly Run[]): boolean {
    let all = true;
    for (const run of runs) {
      if (run.revoked || run.settled) all = false;
      else run.revoked = true;
    }
    return all;
  }

  /** Revoked runs that are still in the air: they fall over on their next step. */
  waiting(): number {
    return [...this.runs].filter(run => run.revoked).length;
  }

  /** How many sweeps have finished unrevoked since the daemon started. */
  finished(): number {
    return this.finishedSweeps;
  }

  /**
   * The same object, every function of it guarded: a call from a revoked run throws, a call from a live one marks it alive
   * (when it starts and when it settles). Objects it holds are guarded as they are read. A guarded method keeps its own `this`.
   */
  guarded<T extends object>(target: T): T {
    if (this.proxies.has(target)) return target;
    const known = this.wrapped.get(target);
    if (known !== undefined) return known as T;
    const proxy = new Proxy(target, {
      get: (object, key) => {
        const member: unknown = Reflect.get(object, key, object);
        if (typeof member === 'function') {
          return (...args: unknown[]) => {
            this.pass();
            const result: unknown = (member as (...given: unknown[]) => unknown).apply(object, args);
            if (!(result instanceof Promise)) return result;
            return result.finally(() => this.touch());
          };
        }
        if (typeof member === 'object' && member !== null && isPlain(member)) return this.guarded(member);
        return member;
      },
    });
    this.wrapped.set(target, proxy);
    this.proxies.add(proxy);
    return proxy;
  }
}

/** An object whose members are looked at through the guard: not an array, a collection, a promise or a date. */
const isPlain = (value: object): boolean =>
  !Array.isArray(value) &&
  !(value instanceof Map) &&
  !(value instanceof Set) &&
  !(value instanceof Promise) &&
  !(value instanceof Date);
