/** Quiet before sharpening; Chrome's screenshot redraw can arrive shortly after the shot finishes. */
export const SHARP_SETTLE_MS = 150;
export const SHARP_ECHO_MS = 15;
/** Every sharp image SENT is confirmed once. An unchanged confirmation ends the chain. */
export const SHARP_CONFIRM_MS = 1_000;

export interface SharpSettlePorts<T> {
  readonly alive: () => boolean;
  readonly guarded: () => boolean;
  readonly scale: () => number;
  readonly native: (event: T) => Promise<string>;
  /** Both guarded and ordinary sharp shots use the existing capture guard, unchanged. */
  readonly take: () => Promise<string>;
  readonly send: (pixels: string, sharp: boolean, event?: T) => void;
  readonly withheld: () => void;
  readonly timers: {
    readonly set: (work: () => void, milliseconds: number) => unknown;
    readonly clear: (timer: never) => void;
  };
}

type Phase = 'idle' | 'native' | 'shot' | 'echo' | 'stopped';

/**
 * ONE cast's frame state machine. Native hashes identify actual changes, including changes held during a shot; guarded native bytes
 * never enter this machine. A busy turn keeps only the newest changed event. Identical echoes neither replace it nor schedule work.
 * Ordinary pages send native motion, sharpen after quiet, then confirm every sent sharp image until one is identical to that shown.
 * Guarded pages take one guarded shot per change, deduplicate its output, and never run a periodic confirmation.
 * The owner stops this instance on every epoch change. No timer, event or late result can survive it.
 */
export class SharpSettle<T> {
  private phase: Phase = 'idle';
  private previousNative: string | undefined;
  private pending: { event?: T } | undefined;
  private force = false;
  private generation = 0;
  private timer: unknown;
  private window: unknown;
  private shown: { pixels: string; sharp: boolean } | undefined;

  constructor(private readonly ports: SharpSettlePorts<T>) {}

  arrived(event: T, hash: string): void {
    if (!this.live()) return;
    const changed = this.force || hash !== this.previousNative;
    this.previousNative = hash;
    this.force = false;
    if (!changed) return;
    this.cancel();
    this.pending = { event };
    this.drain();
  }

  /** Before an input: invalidate old work even when the next native pixels are identical (e.g. masked typing). */
  touched(): void {
    if (!this.live()) return;
    this.generation += 1;
    this.force = true;
    this.pending = undefined;
    this.cancel();
  }

  /** After the input's pixel write: an input itself is a change, even if Chrome sends no redraw. */
  changed(): void {
    if (!this.live()) return;
    this.cancel();
    this.pending = {};
    this.drain();
  }

  stop(): void {
    this.phase = 'stopped';
    this.cancel();
    if (this.window !== undefined) this.ports.timers.clear(this.window as never);
    this.window = undefined;
    this.pending = undefined;
    this.previousNative = undefined;
    this.shown = undefined;
  }

  private live(): boolean {
    return this.phase !== 'stopped' && this.ports.alive();
  }

  private cancel(): void {
    if (this.timer !== undefined) this.ports.timers.clear(this.timer as never);
    this.timer = undefined;
  }

  private arm(wait: number): void {
    this.cancel();
    this.timer = this.ports.timers.set(() => {
      this.timer = undefined;
      if (!this.live()) return;
      // A native frame can still be crossing its guard. Its ending owns the next settle timer.
      if (this.phase === 'idle') void this.shoot();
    }, wait);
  }

  private drain(): void {
    if (!this.live() || this.phase !== 'idle' || this.pending === undefined) return;
    const next = this.pending;
    this.pending = undefined;
    this.cancel();
    this.generation += 1;
    if (this.ports.guarded()) void this.shoot();
    else if (next.event !== undefined) void this.native(next.event);
    else if (this.ports.scale() > 1) this.arm(SHARP_SETTLE_MS);
  }

  private async native(event: T): Promise<void> {
    this.phase = 'native';
    const generation = this.generation;
    try {
      const pixels = await this.ports.native(event);
      if (!this.live() || generation !== this.generation) return;
      this.ports.send(pixels, false, event);
      this.shown = { pixels, sharp: false };
      if (this.ports.scale() > 1) this.arm(SHARP_SETTLE_MS);
    } catch {
      if (this.live()) this.ports.withheld();
    } finally {
      if (this.live()) {
        this.phase = 'idle';
        this.drain();
      }
    }
  }

  private async shoot(): Promise<void> {
    this.phase = 'shot';
    const generation = this.generation;
    try {
      const pixels = await this.ports.take();
      if (!this.live() || generation !== this.generation) return;
      if (this.shown?.sharp !== true || pixels !== this.shown.pixels) {
        this.ports.send(pixels, true);
        this.shown = { pixels, sharp: true };
        if (!this.ports.guarded()) this.arm(SHARP_CONFIRM_MS);
      }
    } catch {
      if (this.live() && this.ports.guarded()) this.ports.withheld();
    } finally {
      if (this.live()) {
        this.phase = 'echo';
        this.window = this.ports.timers.set(() => {
          this.window = undefined;
          if (!this.live()) return;
          this.phase = 'idle';
          this.drain();
        }, SHARP_ECHO_MS);
      }
    }
  }
}
