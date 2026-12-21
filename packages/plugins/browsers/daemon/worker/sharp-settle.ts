/** Quiet before sharpening; Chrome's screenshot redraw can arrive shortly after the shot finishes. */
export const SHARP_SETTLE_MS = 150;
export const SHARP_ECHO_MS = 15;
/** Every sharp image SENT is confirmed once. An unchanged confirmation ends the chain. */
export const SHARP_CONFIRM_MS = 1_000;
/** A screenshot's redraw goes back to the native picture before it. One that has not by now may be a real change: look once more. */
export const SHARP_RETURN_MS = 250;
/** The most a screenshot's redraw may be rendered after the shot ended and still be taken for ITS redraw. The window starts at SHARP_ECHO_MS and grows to what this machine shows. */
const SHARP_ECHO_MAX_MS = 1_000;
/** The longest wait put between shots that keep finding the page unchanged: a page that cannot be made quiet costs little CPU. */
const SHARP_BACKOFF_MAX_MS = 4_000;
/** Redraw-triggered shots in a row that found the page unchanged before each next one waits (doubling from SHARP_SETTLE_MS). */
const FREE_EQUAL_SHOTS = 2;
/** Shots in a row that found the same picture, on either path. After these nothing is shot for a frame with no usable render time whose picture was already seen: only an input, a frame with a render time or a picture not seen before looks again. */
const EQUAL_SHOT_BUDGET = 3;
/** The redraw pictures remembered once the budget is spent. */
const SEEN_MAX = 8;
/** Looks in a row that found nothing new. After these a redraw that never goes back is believed, so a still page stays quiet. */
const RETURN_LOOKS = 2;

export interface SharpSettlePorts<T> {
  readonly now: () => number;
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
interface Exposure {
  readonly start: number;
  end?: number;
}

/**
 * ONE cast's frame state machine. Native hashes identify actual changes, including changes held during a shot; guarded native bytes
 * never enter this machine. A busy turn keeps only the last event. Compare it AFTER the turn/window, against the preceding processed
 * native event: a screenshot can generate two different redraw JPEGs before returning to the preceding native bytes.
 * Ordinary pages send native motion, sharpen after quiet, then confirm every sent sharp image until one is identical to that shown.
 * Guarded pages take one guarded shot per change and deduplicate its output. EVERY sent shot is confirmed once, at either scale.
 * An equal confirmation also validates up to four native redraw hashes as echoes of this content, including late redraws. A real
 * change or input clears those aliases. They are hashes only; no guarded native pixels enter or leave this machine.
 * An alias is only believed when the page goes back to its preceding native picture: the page itself may have moved to a picture a
 * redraw once showed, inside our own shot. One that stays gets one guarded shot, which sends nothing when the picture is unchanged.
 * The owner stops this instance on every epoch change. No timer, event or late result can survive it.
 */
export class SharpSettle<T> {
  private phase: Phase = 'idle';
  private previousNative: string | undefined;
  private pending: { event?: T; hash?: string; forced: boolean; echo: boolean; unclassified?: boolean } | undefined;
  private force = false;
  private generation = 0;
  private timer: unknown;
  private window: unknown;
  private unreturned: { hash: string; timer: unknown } | undefined;
  private looks = 0;
  private shown: { pixels: string; sharp: boolean } | undefined;
  private lastShotPixels: string | undefined;
  private redraws: string[] = [];
  private contentRedraws: string[] = [];
  private readonly echoes = new Set<string>();
  private readonly exposures: Exposure[] = [];
  private since: number;
  /** How late after a shot ended a redraw of it may still be rendered; learned from redraws that proved to be redraws. */
  private echoWindow = SHARP_ECHO_MS;
  /** The last frame rendered just after a shot, outside the window: if the next shot finds the page unchanged it WAS a redraw, and this machine is that slow. */
  private suspect: { hash: string; lag: number } | undefined;
  /** Redraw-triggered shots in a row that found the page unchanged. */
  private equalRun = 0;
  /** Pictures seen while shots kept finding the page unchanged: once the budget is spent a frame of one of these is a redraw, never a reason to shoot. */
  private readonly seen = new Set<string>();
  /** Probes since the budget was spent: each looks at one picture not seen before and waits longer than the last. */
  private probes = 0;
  /** The pending delayed shot keeps the deadline it was given; later changes join it. */
  private due = false;

  constructor(private readonly ports: SharpSettlePorts<T>) {
    this.since = ports.now();
  }

  arrived(event: T, hash: string, renderedAt?: unknown): void {
    if (!this.live()) return;
    const now = this.ports.now();
    const at = typeof renderedAt === 'number' ? renderedAt * 1000 : Number.NaN;
    const valid = Number.isFinite(at) && at >= this.since && at <= now + 1;
    const own = valid && this.exposures.some(shot => at >= shot.start && at <= (shot.end ?? now) + this.echoWindow);
    const last = this.exposures.at(-1);
    if (valid && !own && last?.end !== undefined && at >= last.start && at - last.end <= SHARP_ECHO_MAX_MS)
      this.suspect = { hash, lag: at - last.end };
    const echo = own && this.echoes.has(hash);
    if (own) {
      if (this.phase === 'shot' || this.phase === 'echo') this.remember(this.redraws, hash);
      else this.remember(this.contentRedraws, hash);
    }
    if (this.phase === 'idle' && !this.force && this.pending?.forced !== true && echo) {
      this.expectReturn(hash);
      return;
    }
    this.pending = {
      event,
      hash,
      forced: !valid || this.force || this.pending?.forced === true,
      echo,
      unclassified: !valid,
    };
    this.force = false;
    this.drain();
  }

  /** An input revokes old echo authority and queues a real change, even when its native pixels will be identical. */
  touched(): void {
    if (!this.live()) return;
    // A guarded picture owns the pixel turn before the waiting input. Publishing that safe picture keeps typing advancing;
    // the input is held for the next shot. Nothing newer can have been sent while this shot owns the cast.
    if (this.phase !== 'shot' || !this.ports.guarded()) this.generation += 1;
    this.forgetEchoes();
    this.equalRun = 0;
    this.forgetSeen();
    this.force = true;
    this.pending = undefined;
    this.forgetReturn();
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
    this.generation += 1;
    this.touched();
    this.since = this.ports.now();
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
    this.forgetReturn();
    this.forgetEchoes();
  }

  private live(): boolean {
    return this.phase !== 'stopped' && this.ports.alive();
  }

  private cancel(): void {
    if (this.timer !== undefined) this.ports.timers.clear(this.timer as never);
    this.timer = undefined;
    this.due = false;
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
    const before = this.previousNative;
    if (next.hash !== undefined) this.previousNative = next.hash;
    if (!changed) return;
    if (this.equalRun >= EQUAL_SHOT_BUDGET && next.unclassified !== true) {
      // A frame with a usable render time that is none of our own redraws is a real change: the budget starts over.
      this.equalRun = 0;
      this.forgetSeen();
    }
    if (this.equalRun > 0 && next.hash !== undefined && next.unclassified === true) {
      if (before !== undefined) this.see(before);
      if (this.equalRun >= EQUAL_SHOT_BUDGET && this.seen.has(next.hash)) {
        // Nothing more is shot for a picture already seen of this page. An ordinary page still shows the frame it was given, without sharpening it.
        if (!this.ports.guarded() && next.event !== undefined) {
          this.cancel();
          void this.native(next.event, false);
        }
        return;
      }
      // The budget is spent and this picture is new: one look, later each time.
      if (this.equalRun >= EQUAL_SHOT_BUDGET) {
        this.probes += 1;
        this.equalRun = EQUAL_SHOT_BUDGET - 1;
      }
      this.see(next.hash);
    }
    // Suspend learned aliases on a real native change. Only an equal guarded picture can validate them again for this content.
    this.echoes.clear();
    // A delayed shot already waiting keeps its deadline; this change joins it.
    if (!(this.ports.guarded() && this.due)) this.cancel();
    this.generation += 1;
    this.looks = 0;
    this.forgetReturn();
    if (this.ports.guarded()) this.trigger();
    else if (next.event !== undefined) void this.native(next.event);
    else if (this.ports.scale() > 1) this.arm(SHARP_SETTLE_MS);
  }

  private async native(event: T, sharpen = true): Promise<void> {
    this.phase = 'native';
    const generation = this.generation;
    try {
      const pixels = await this.ports.native(event);
      if (!this.live() || generation !== this.generation) return;
      this.ports.send(pixels, false, event);
      this.shown = { pixels, sharp: false };
      if (sharpen && this.ports.scale() > 1) this.arm(SHARP_SETTLE_MS);
    } catch {
      if (this.live()) this.ports.withheld();
    } finally {
      if (this.live()) {
        this.phase = 'idle';
        this.drain();
      }
    }
  }

  /** A redraw-triggered shot: at once at first, then later and later while each finds the page unchanged. */
  private trigger(): void {
    if (this.due) return;
    if (this.equalRun < FREE_EQUAL_SHOTS) {
      void this.shoot();
      return;
    }
    this.cancel();
    this.due = true;
    this.timer = this.ports.timers.set(
      () => {
        this.timer = undefined;
        this.due = false;
        if (this.live() && this.phase === 'idle') void this.shoot();
      },
      Math.min(SHARP_BACKOFF_MAX_MS, SHARP_SETTLE_MS * 2 ** (this.equalRun - FREE_EQUAL_SHOTS + this.probes)),
    );
  }

  private async shoot(): Promise<void> {
    this.phase = 'shot';
    const exposure: Exposure = { start: this.ports.now() };
    this.exposures.push(exposure);
    if (this.exposures.length > 4) this.exposures.shift();
    this.redraws = this.previousNative === undefined ? [] : [this.previousNative];
    const generation = this.generation;
    try {
      const pixels = await this.ports.take();
      if (!this.live() || generation !== this.generation) return;
      const equal = this.lastShotPixels === pixels || (this.shown?.sharp === true && this.shown.pixels === pixels);
      if (equal && this.suspect !== undefined) {
        // A frame rendered after its window was the page's own redraw of the shot before: the window is as slow as the machine.
        this.echoWindow = Math.min(SHARP_ECHO_MAX_MS, Math.max(this.echoWindow, this.suspect.lag + SHARP_ECHO_MS));
        this.remember(this.contentRedraws, this.suspect.hash);
      }
      this.suspect = undefined;
      this.equalRun = equal ? this.equalRun + 1 : 0;
      if (!equal) this.forgetSeen();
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
      exposure.end = this.ports.now();
      if (this.live()) {
        this.phase = 'echo';
        this.window = this.ports.timers.set(() => {
          this.window = undefined;
          if (!this.live()) return;
          this.phase = 'idle';
          // Intermediate redraws are discarded. The LAST event is compared with the native event processed before this shot.
          if (this.pending?.forced !== true && this.pending?.echo === true) {
            this.expectReturn(this.pending.hash);
            this.pending = undefined;
          }
          for (const hash of this.redraws) this.remember(this.contentRedraws, hash);
          this.drain();
        }, SHARP_ECHO_MS);
      }
    }
  }

  /** The last redraw seen: the preceding native picture ends the doubt, any other must go back to it in time. */
  private expectReturn(hash: string | undefined): void {
    this.forgetReturn();
    if (hash === undefined || hash === this.previousNative || this.looks >= RETURN_LOOKS) return;
    const look = () => {
      if (!this.live()) return;
      if (this.phase !== 'idle') {
        this.unreturned = { hash, timer: this.ports.timers.set(look, SHARP_RETURN_MS) };
        return;
      }
      this.unreturned = undefined;
      this.looks += 1;
      this.previousNative = hash;
      this.cancel();
      void this.shoot();
    };
    this.unreturned = { hash, timer: this.ports.timers.set(look, SHARP_RETURN_MS) };
  }

  private forgetReturn(): void {
    if (this.unreturned !== undefined) this.ports.timers.clear(this.unreturned.timer as never);
    this.unreturned = undefined;
  }

  private remember(hashes: string[], hash: string): void {
    if (!hashes.includes(hash) && hashes.length < 4) hashes.push(hash);
  }

  private echo(hash: string): void {
    if (this.echoes.size < 4) this.echoes.add(hash);
  }

  private see(hash: string): void {
    if (this.seen.size < SEEN_MAX) this.seen.add(hash);
  }

  private forgetSeen(): void {
    this.seen.clear();
    this.probes = 0;
  }

  private forgetEchoes(): void {
    this.echoes.clear();
    this.exposures.length = 0;
    this.redraws = [];
    this.contentRedraws = [];
    this.lastShotPixels = undefined;
    this.suspect = undefined;
  }
}
