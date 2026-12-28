/**
 * The sweep LOOP: the timer that makes supervision happen without anyone asking,
 * and the serialization that stops two sweeps racing each other's state.
 *
 * WHY THIS IS A MODULE AND NOT FOUR LINES IN THE COMPOSITION ROOT. Both of the
 * decisions here have already been made wrongly somewhere and cost something:
 *
 * - SERIALIZATION. The periodic sweep and a manual `POST /v1/warden/run` mutate
 *   the same durable document. Two overlapping runs each read it before the other
 *   wrote, so the second resurrects a spawn gap the first had already spent and
 *   the pair can put two wardens on the host against a cap of one. The chain here
 *   makes every run wait for the previous one, and it survives a FAILED run —
 *   chaining only on success would wedge supervision permanently the first time a
 *   sweep threw.
 *
 * - A SWEEP AT BOOT. Without one, `warden status` answers "no sweep has ever run"
 *   for a whole interval after every daemon restart, and on a five-minute cadence
 *   a restart loop means it never answers anything else. The boot sweep is fired
 *   and NOT awaited: a daemon must not hold its own startup on a fleet read.
 *
 * WHY THE SCHEDULER IS INJECTED. So this is testable without waiting real minutes,
 * and so the daemon's own `setInterval` stays in the composition root with every
 * other host call.
 */

/** The scheduling the loop needs, injected so a test drives it directly. */
export interface WardenScheduler {
  /** Calls `tick` every `intervalMs`, returning the cancel. */
  every(intervalMs: number, tick: () => void): () => void;
  /** Calls `action` once after `delayMs`, returning the cancel. */
  after(delayMs: number, action: () => void): () => void;
  /** Wall-clock milliseconds, for "when is the next sweep". */
  nowMs(): number;
}

/** One sweep, as the loop calls it. */
export interface WardenSweepRunner<Result> {
  run(options: { readonly force: boolean }): Promise<Result>;
  intervalMs(): Promise<number>;
}

/**
 * How long an event waits before its sweep runs, so a burst — a turn ending, then the question it ends
 * on — becomes one sweep rather than two.
 */
export const WARDEN_TRIGGER_DEBOUNCE_MS = 5_000;

/**
 * The least time between two event-driven sweeps. Events are cheap to produce: a fleet of busy ferrets
 * ends turns constantly, and a sweep per turn would read the whole fleet every few seconds. The timer
 * is unaffected; this only spaces the extra sweeps.
 */
export const WARDEN_TRIGGER_MIN_GAP_MS = 60_000;

/** After the LAST ferret a computer restart handed over, the look waits this long for one more. */
export const WARDEN_BOOT_LOOK_QUIET_MS = 3_000;
/** However long the hand-overs keep coming, the look comes at the latest this long after the FIRST of them. */
export const WARDEN_BOOT_LOOK_MAX_MS = 15_000;

/**
 * Serializes runs and owns the timer.
 *
 * `Result` is generic so this module stays independent of the wire shape a run
 * answers with — the loop's job is ordering, not reporting.
 */
export class WardenSweepLoop<Result> {
  /** The tail of the run chain. Always settled, never rejected. */
  private chain: Promise<void> = Promise.resolve();
  private armed: { readonly atMs: number; readonly intervalMs: number } | undefined;
  private pendingTrigger: (() => void) | undefined;
  private lastTriggeredAtMs: number | undefined;
  /** The open window of a computer restart's hand-overs: when the first came, and the look that is waiting for the last. */
  private bootLook: { readonly firstAtMs: number; readonly cancel: () => void } | undefined;
  /** An unattended sweep is queued and has not started yet: another would only read the same fleet again. */
  private unattendedWaiting = false;

  constructor(
    private readonly runner: WardenSweepRunner<Result>,
    private readonly scheduler: WardenScheduler,
  ) {}

  /**
   * One sweep, after every sweep already queued.
   *
   * The chain is advanced with a swallowing continuation rather than the run's own
   * promise, so a rejected run leaves the chain settled and the NEXT run still
   * happens. The rejection itself is still delivered to this caller — an operator
   * who asked for a sweep must be told it failed.
   */
  async run(force: boolean): Promise<Result> {
    return await this.exclusive(async () => await this.runner.run({ force }));
  }

  /**
   * Any other change to the sweep's durable state, in the same chain as the sweeps — an owner's request
   * for an investigation writes the queue a running sweep would otherwise overwrite.
   */
  async exclusive<T>(work: () => Promise<T>): Promise<T> {
    const queued = this.chain.then(work);
    this.chain = queued.then(
      () => undefined,
      () => undefined,
    );
    return await queued;
  }

  /**
   * A sweep nobody is waiting on — the timer's, or one an event brought forward — unless one is already
   * queued and has not started. Those callers want "a sweep soon", and a queued one that has not started
   * yet will read the fleet as it is when it does.
   *
   * WHY. The timer fires whether or not the last sweep finished, and each fire used to append a run to
   * the chain. On 2026-12-16 one sweep ran for over eighty minutes (a quadratic look at a lead's 20,000-send
   * ledger), and every interval and every event added another full-fleet sweep behind it — a queue that
   * only grew while the daemon was slowest, then ran back to back once it drained. A run someone asked
   * for ({@link run}) is never coalesced: that caller is owed its own sweep's result.
   */
  private runUnattended(): void {
    if (this.unattendedWaiting) return;
    this.unattendedWaiting = true;
    void this.exclusive(async () => {
      this.unattendedWaiting = false;
      return await this.runner.run({ force: false });
    }).catch(() => undefined);
  }

  /**
   * Bring a sweep forward because something happened. Coalesced: while one event sweep is pending,
   * another event changes nothing, and two event sweeps are at least {@link WARDEN_TRIGGER_MIN_GAP_MS}
   * apart. Ignored before the loop is armed — a daemon that is not serving yet does not sweep.
   *
   * Answers whether this call scheduled a sweep.
   */
  trigger(): boolean {
    if (this.armed === undefined || this.pendingTrigger !== undefined) return false;
    const nowMs = this.scheduler.nowMs();
    const gapEndsAt = this.lastTriggeredAtMs === undefined ? nowMs : this.lastTriggeredAtMs + WARDEN_TRIGGER_MIN_GAP_MS;
    const delay = Math.max(WARDEN_TRIGGER_DEBOUNCE_MS, gapEndsAt - nowMs);
    this.pendingTrigger = this.scheduler.after(delay, () => {
      this.pendingTrigger = undefined;
      this.lastTriggeredAtMs = this.scheduler.nowMs();
      this.runUnattended();
    });
    return true;
  }

  /**
   * The look after a computer restart handed a ferret over. Core hands them over one by one over some seconds, so a look
   * after the first sees one ferret and the rest would wait the gap of {@link trigger}. This one waits
   * {@link WARDEN_BOOT_LOOK_QUIET_MS} after the LAST hand-over (each new one moves it), but never past
   * {@link WARDEN_BOOT_LOOK_MAX_MS} after the FIRST, then runs one sweep that sees them all.
   *
   * It is a door of its own: it neither obeys nor sets the gap between event sweeps, so an ordinary event keeps its gap, and a
   * second restart a minute later works again. Ignored before the loop is armed, as {@link trigger} is.
   */
  triggerAfterBoot(): boolean {
    if (this.armed === undefined) return false;
    const nowMs = this.scheduler.nowMs();
    const firstAtMs = this.bootLook?.firstAtMs ?? nowMs;
    this.bootLook?.cancel();
    const delay = Math.min(WARDEN_BOOT_LOOK_QUIET_MS, Math.max(0, firstAtMs + WARDEN_BOOT_LOOK_MAX_MS - nowMs));
    const cancel = this.scheduler.after(delay, () => {
      this.bootLook = undefined;
      this.runUnattended();
    });
    this.bootLook = { firstAtMs, cancel };
    return true;
  }

  /** When the timer next fires, or `undefined` before it is armed. */
  nextDueAtMs(): number | undefined {
    if (this.armed === undefined) return undefined;
    const elapsed = Math.max(0, this.scheduler.nowMs() - this.armed.atMs);
    return this.armed.atMs + (Math.floor(elapsed / this.armed.intervalMs) + 1) * this.armed.intervalMs;
  }

  /**
   * Arm the periodic sweep and return the disarm.
   *
   * The cadence is read ONCE, here, and the timer keeps firing on it until the
   * daemon restarts: a configuration PATCH that changes `intervalMinutes` takes
   * effect on the next boot rather than re-arming a live timer. Re-arming would
   * mean a sweep could cancel the timer that is currently running it, and the
   * daemon's own staleness detector measures lateness against the cadence it was
   * told at boot — so a timer that silently changed period would make every
   * on-time sweep look late.
   *
   * Errors from the periodic run are swallowed. An unhandled rejection from a
   * background timer takes down a daemon whose fleet is fine, and a sweep that
   * could not run is already visible as the next status response's staleness.
   */
  async arm(): Promise<() => void> {
    const intervalMs = await this.runner.intervalMs();
    const cancel = this.scheduler.every(intervalMs, () => {
      this.runUnattended();
    });
    this.armed = { atMs: this.scheduler.nowMs(), intervalMs };
    // Fired, not awaited: a daemon must not hold startup on a fleet read, and the
    // sweep it triggers goes through the same chain as every other.
    this.runUnattended();
    return () => {
      this.armed = undefined;
      this.pendingTrigger?.();
      this.pendingTrigger = undefined;
      this.bootLook?.cancel();
      this.bootLook = undefined;
      cancel();
    };
  }
}
