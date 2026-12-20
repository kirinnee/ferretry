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
 * never enter this machine. A busy turn keeps only the last event. Compare it AFTER the turn/window, against the preceding processed
 * native event: a screenshot can generate two different redraw JPEGs before returning to the preceding native bytes.
 * Ordinary pages send native motion, sharpen after quiet, then confirm every sent sharp image until one is identical to that shown.
 * Guarded pages take one guarded shot per change and deduplicate its output. EVERY sent shot is confirmed once, at either scale.
 * An equal confirmation also validates up to four native redraw hashes as echoes of this content, including late redraws. A real
 * change or input clears those aliases. They are hashes only; no guarded native pixels enter or leave this machine.
 * The owner stops this instance on every epoch change. No timer, event or late result can survive it.
 */
export class SharpSettle<T> {
  private phase: Phase = 'idle';
  private previousNative: string | undefined;
  private pending: { event?: T; hash?: string; forced: boolean; echo: boolean } | undefined;
  private force = false;
  private generation = 0;
  private timer: unknown;
  private window: unknown;
  private shown: { pixels: string; sharp: boolean } | undefined;
  private lastShotPixels: string | undefined;
  private redraws: string[] = [];
  private contentRedraws: string[] = [];
  private readonly echoes = new Set<string>();

  constructor(private readonly ports: SharpSettlePorts<T>) {}

  arrived(event: T, hash: string): void {
    if (!this.live()) return;
    const echo = this.echoes.has(hash);
    if (this.phase === 'shot' || this.phase === 'echo') {
      this.remember(this.redraws, hash);
    } else if (!this.force && this.pending?.forced !== true && echo) return;
    this.pending = { event, hash, forced: this.force || this.pending?.forced === true, echo };
    this.force = false;
    this.drain();
  }

  /** Before an input: invalidate old work even when the next native pixels are identical (e.g. masked typing). */
  touched(): void {
    if (!this.live()) return;
    this.generation += 1;
    this.forgetEchoes();
    this.force = true;
    this.pending = undefined;
    this.cancel();
  }

  /** After the input's pixel write: an input itself is a change, even if Chrome sends no redraw. */
  changed(): void {
    if (!this.live()) return;
    this.cancel();
    this.pending = { forced: true, echo: false };
    this.force = false;
    this.drain();
  }

  /** A new document may render the same JPEG, but its clean scan and native history belong to the preceding document. */
  documentChanged(): void {
    this.touched();
    this.previousNative = undefined;
  }

  stop(): void {
    this.phase = 'stopped';
    this.cancel();
    if (this.window !== undefined) this.ports.timers.clear(this.window as never);
    this.window = undefined;
    this.pending = undefined;
    this.previousNative = undefined;
    this.shown = undefined;
    this.forgetEchoes();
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
    const changed =
      next.forced || (!this.ports.guarded() && this.ports.scale() === 1) || next.hash !== this.previousNative;
    if (next.hash !== undefined) this.previousNative = next.hash;
    if (!changed) return;
    // Suspend learned aliases on a real native change. Only an equal guarded picture can validate them again for this content.
    this.echoes.clear();
    if (next.hash !== undefined && this.lastShotPixels !== undefined) this.remember(this.contentRedraws, next.hash);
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
    this.redraws = this.previousNative === undefined ? [] : [this.previousNative];
    const generation = this.generation;
    try {
      const pixels = await this.ports.take();
      if (!this.live() || generation !== this.generation) return;
      const equal = this.lastShotPixels === pixels || (this.shown?.sharp === true && this.shown.pixels === pixels);
      if (equal) {
        // Equality is against the preceding screenshot, even when a late redraw put a native image on screen in between. That image
        // still needs its sharp replacement, but its validated redraw hashes must not keep postponing the confirmation forever.
        for (const hash of this.contentRedraws) this.echo(hash);
        if (this.previousNative !== undefined) this.echo(this.previousNative);
      }
      this.lastShotPixels = pixels;
      if (this.shown?.sharp !== true || pixels !== this.shown.pixels) {
        this.ports.send(pixels, true);
        this.shown = { pixels, sharp: true };
        if (!equal) this.contentRedraws = this.redraws;
        this.arm(SHARP_CONFIRM_MS);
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
          // Intermediate redraws are discarded. The LAST event is compared with the native event processed before this shot.
          if (this.pending?.forced !== true && this.pending?.echo === true) this.pending = undefined;
          for (const hash of this.redraws) this.remember(this.contentRedraws, hash);
          this.drain();
        }, SHARP_ECHO_MS);
      }
    }
  }

  private remember(hashes: string[], hash: string): void {
    if (!hashes.includes(hash) && hashes.length < 4) hashes.push(hash);
  }

  private echo(hash: string): void {
    if (this.echoes.size < 4) this.echoes.add(hash);
  }

  private forgetEchoes(): void {
    this.echoes.clear();
    this.redraws = [];
    this.contentRedraws = [];
    this.lastShotPixels = undefined;
  }
}
