/**
 * THE CAPS: what a bus holds at once, counted, never queued (rule 3 "Never blocks"). A take that does not fit answers
 * `false` and the caller answers `busy` AT ONCE. Three counters, all the same shape:
 * - per CALLER and in TOTAL: one caller can fill its own 16 slots and nothing else (`Caps`);
 * - per LANE: one lane per effect kind, so a hung `send` fills the `send` lane and `stop` still runs (`Lanes`).
 * A slot is taken once and released once; a double release is ignored, so a late answer cannot free a slot twice.
 */
export class Caps {
  private readonly byCaller = new Map<string, number>();
  private total = 0;

  constructor(
    private readonly maxTotal: number,
    private readonly maxPerCaller: number,
  ) {}

  /** `true` when a slot was taken for `caller`: under both its own cap and the bus's total. */
  take(caller: string): boolean {
    const held = this.byCaller.get(caller) ?? 0;
    if (held >= this.maxPerCaller || this.total >= this.maxTotal) return false;
    this.byCaller.set(caller, held + 1);
    this.total += 1;
    return true;
  }

  release(caller: string): void {
    const held = this.byCaller.get(caller);
    if (held === undefined) return;
    if (held <= 1) this.byCaller.delete(caller);
    else this.byCaller.set(caller, held - 1);
    this.total -= 1;
  }

  /** Slots held in all: the drain is over when this is 0. */
  get held(): number {
    return this.total;
  }
}

/** Per-lane concurrency: a method names its lane (`send`, `stop`, …); a lane nobody sized gets `fallback`. */
export class Lanes {
  private readonly held = new Map<string, number>();

  constructor(
    private readonly sizes: Readonly<Record<string, number>>,
    private readonly fallback: number,
  ) {}

  take(lane: string): boolean {
    const held = this.held.get(lane) ?? 0;
    if (held >= (this.sizes[lane] ?? this.fallback)) return false;
    this.held.set(lane, held + 1);
    return true;
  }

  release(lane: string): void {
    const held = this.held.get(lane);
    if (held === undefined) return;
    if (held <= 1) this.held.delete(lane);
    else this.held.set(lane, held - 1);
  }
}
