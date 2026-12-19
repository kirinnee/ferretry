/**
 * THE KICK GATE (Work wiring E6): a board write, a ferret start and a ferret change each ask the planning job to run now, and a
 * burst of them (a plan's own starts, a lead creating ten tasks) would run it back to back, each run reading the whole open board
 * twice. The gate turns a burst into ONE run: the first request opens a window, requests inside it are absorbed, and the kick
 * happens when the window closes. The job's own 30 s beat still runs when nobody asks.
 *
 * Time comes from the injected `sleep` (the kernel clock's sleep), never from a clock read here; `stop` ends a window early
 * without kicking (the daemon is stopping).
 */

/** How long a burst is gathered before the one run: long enough to absorb one board write's fan-out, short enough to feel prompt. */
export const KICK_WINDOW_MS = 2_000;

export interface KickGatePorts {
  /** Runs the job now (coalesced with a running one by the kernel). */
  readonly kick: () => void;
  /** Resolves after `ms`; it may reject when `signal` aborts (the window then ends without a kick). */
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<unknown>;
  readonly windowMs?: number;
  readonly onError?: (error: unknown) => void;
}

export class KickGate {
  private gathering_ = false;
  private readonly stopping = new AbortController();

  constructor(private readonly ports: KickGatePorts) {}

  /** Asks for a run. Inside an open window this is absorbed; otherwise it opens one. Never throws, never blocks. */
  request(): void {
    if (this.gathering_ || this.stopping.signal.aborted) return;
    this.gathering_ = true;
    void this.window();
  }

  /** Ends the open window without a kick, and refuses new ones. */
  stop(): void {
    this.stopping.abort();
  }

  /** Whether a window is open now (a request would be absorbed). */
  get gathering(): boolean {
    return this.gathering_;
  }

  private async window(): Promise<void> {
    try {
      await this.ports.sleep(this.ports.windowMs ?? KICK_WINDOW_MS, this.stopping.signal);
      if (this.stopping.signal.aborted) return;
      this.gathering_ = false;
      this.ports.kick();
    } catch (error) {
      if (!this.stopping.signal.aborted) this.ports.onError?.(error);
    } finally {
      this.gathering_ = false;
    }
  }
}
