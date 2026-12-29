/** Quiet before sharpening; Chrome's screenshot redraw can arrive shortly after the shot finishes. */
export const SHARP_SETTLE_MS = 150;
export const SHARP_ECHO_MS = 15;
/** Every sharp image SENT is confirmed once. An unchanged confirmation ends the chain. */
export const SHARP_CONFIRM_MS = 1_000;
/** A screenshot's redraw goes back to the native picture before it. One that has not by now may be a real change: look once more. */
export const SHARP_RETURN_MS = 250;
/** Chrome stamps a frame with the moment it is meant to be displayed, which may be a little ahead (measured on Chrome 156: 9 to 12 ms). Further ahead is no stamp. */
const SHARP_AHEAD_MS = 100;
/** Once the budget is spent a guarded page, which has no native picture to fall back on, is looked at at most once per this window (fixed deadline, never restarted). */
export const SHARP_RECONCILE_MS = 2_000;
/** The most a screenshot's redraw may be rendered after the shot ended and still be taken for ITS redraw. The window starts at SHARP_ECHO_MS and grows to what this machine shows. */
const SHARP_ECHO_MAX_MS = 1_000;
/**
 * ONE budget for every capture on either path: shots in a row that found the same picture as the last one delivered. Nothing refills
 * it but a capture whose pixels differ (verified progress) or an input / new document; a timestamp never does. When it is spent an
 * ordinary page gets ONE more reconciliation (its native frames keep reaching the viewer), and a guarded page, which has no native
 * picture, goes on at a RATE: one coalesced reconciliation per SHARP_RECONCILE_MS while its native state keeps differing from the one
 * last shot, none once the changes stop.
 */
const EQUAL_SHOT_BUDGET = 3;
/** The native hashes remembered as rendering the delivered picture. */
const VERIFIED_MAX = 8;
/** Captures that must have found the same sharp picture from one native state before that picture is sent for it again without a capture. */
const SURE_LOOKS = 2;
/** Consecutive reconciliations that found the picture already sent, with no input or new document between. After these only a native hash never seen re-arms one. */
const RECONCILE_BACKSTOP = 5;
/** The hashes remembered once the backstop counts; when it is full nothing more is new, so the total stays finite. */
const KNOWN_MAX = 32;
/** Looks in a row that found nothing new. After these a redraw that never goes back is believed, so a still page stays quiet. */
const RETURN_LOOKS = 2;

export interface SharpSettlePorts<T> {
  readonly now: () => number;
  readonly alive: () => boolean;
  readonly guarded: () => boolean;
  readonly scale: () => number;
  /** The time between two native frames the cast is paced to (0 when it is not): a page that moves is quiet between frames, not still. */
  readonly spacing?: () => number;
  /** Whether every picture is wished at the full pixels, also while the page moves. */
  readonly crisp?: () => boolean;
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
  /** The native state it began with. */
  readonly sampled: string;
  /** No native frame arrived while it was taken, so it vouched for that state. */
  steady?: boolean;
  end?: number;
  /** Frames taken for its redraw. */
  redraws: number;
}

/**
 * ONE cast's frame state machine. Native hashes identify actual changes, including changes held during a shot; guarded native bytes
 * never enter this machine. A busy turn keeps only the last event. Compare it AFTER the turn/window, against the preceding processed
 * native event: a screenshot can generate two different redraw JPEGs before returning to the preceding native bytes.
 * Ordinary pages send native motion, sharpen after quiet, then confirm every sent sharp image until one is identical to that shown.
 * When every viewer wishes it (`crisp`) an ordinary page is shot per change too, through the same guard: a shot that is refused, and a page whose
 * equal-shot budget is spent, are sent the native picture as before, so a crisp page never stands still while the page moves.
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
  private pending: { event?: T; hash?: string; forced: boolean; echo: boolean } | undefined;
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
  /** Shots in a row that found the same picture as the last one delivered (the one budget). */
  private equalShots = 0;
  /**
   * The newest native hash seen, and the native hashes known to render as the picture last delivered: those that captures which found it
   * began with, and how many did. A redraw's hash is NOT one of them: a real change can be mistaken for a redraw while the page passes
   * through it, and must be looked at when it comes for good. A newest hash outside that set has not been looked at.
   */
  private latest: string | undefined;
  /** Native frames seen so far: a capture can only vouch for a native hash if none arrived while it was taken. */
  private frames = 0;
  private readonly verified = new Map<string, number>();
  /** A capture that sampled something else than its start hash and found the picture already sent: its start state, credited if it comes straight back. */
  private startCredit: { hash: string; until: number } | undefined;
  /** Reconciliations in a row that found the picture already sent, and every native hash seen meanwhile. */
  private reconciled = 0;
  private reconciling = false;
  private readonly known = new Set<string>();
  /** The newest native hash was never seen while reconciliations were being counted. */
  private fresh = true;
  /** Native hashes that were sent as a change. */
  private readonly changes = new Set<string>();
  /** A guarded reconciliation is waiting on its fixed deadline; later changes join it. */
  private due = false;
  /** The change the crisp shot in flight is of; nothing during any other shot. */
  private moving: { readonly event: T; readonly hash: string | undefined } | undefined;
  /** The last crisp shot was refused: its change is sent as Chrome drew it. */
  private refused = false;

  constructor(private readonly ports: SharpSettlePorts<T>) {
    this.since = ports.now();
  }

  arrived(event: T, hash: string, renderedAt?: unknown): void {
    if (!this.live()) return;
    this.latest = hash;
    this.frames += 1;
    const now = this.ports.now();
    const credit = this.startCredit;
    this.startCredit = undefined;
    // The state a capture began with came straight back after it: that capture was disturbed by its own redraw, nothing else changed.
    if (credit !== undefined && credit.hash === hash && now <= credit.until) this.verify(hash);
    this.fresh = !this.known.has(hash) && this.known.size < KNOWN_MAX;
    if (this.fresh && this.reconciled > 0) this.known.add(hash);
    const stamp = typeof renderedAt === 'number' ? renderedAt * 1000 : Number.NaN;
    // A frame that is here was rendered by now, whatever moment it is meant to be displayed at.
    const at = stamp <= now + SHARP_AHEAD_MS ? Math.min(stamp, now) : Number.NaN;
    const valid = Number.isFinite(at) && at >= this.since;
    const own = valid && this.exposures.some(shot => at >= shot.start && at <= (shot.end ?? now) + this.echoWindow);
    const last = this.exposures.at(-1);
    // Rendered before the shot ended, delivered after it: that shot was not of the state it began with, unless the page goes straight back.
    if (valid && last?.steady === true && last.end !== undefined && at <= last.end && last.sampled !== hash) {
      last.steady = false;
      this.unverify(last.sampled);
      this.startCredit = { hash: last.sampled, until: last.end + SHARP_RETURN_MS };
    }
    if (valid && !own && last?.end !== undefined && at >= last.start && at - last.end <= SHARP_ECHO_MAX_MS)
      this.suspect = { hash, lag: at - last.end };
    const echo = own && (this.echoes.has(hash) || this.redrawn(hash, at, last));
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
    };
    this.force = false;
    this.drain();
  }

  /**
   * Some machines answer EVERY shot with a native picture never seen before, so its hash is never learned. On an ordinary page whose last
   * shot found nothing new, a frame rendered with that shot is therefore taken for its redraw as well: looked at if it stays, not sent soft.
   * One that was sent as a change before is only taken for it in the shortest window.
   */
  private redrawn(hash: string, at: number, shot: Exposure | undefined): boolean {
    if (this.equalShots === 0 || shot === undefined || this.ports.guarded()) return false;
    const window = this.changes.has(hash) ? SHARP_ECHO_MS : this.echoWindow;
    if (at < shot.start || at >= (shot.end ?? this.ports.now()) + window) return false;
    shot.redraws += 1;
    // No look is left to tell a change from a redraw: a frame more than the shot before made is a change.
    return this.looks < RETURN_LOOKS || shot.redraws <= (this.exposures.at(-2)?.redraws ?? 0);
  }

  /** An input revokes old echo authority and queues a real change, even when its native pixels will be identical. */
  touched(): void {
    if (!this.live()) return;
    // A guarded picture owns the pixel turn before the waiting input. Publishing that safe picture keeps typing advancing;
    // the input is held for the next shot. Nothing newer can have been sent while this shot owns the cast.
    // A crisp picture of a page in motion likewise: somebody who scrolls sends an input for every one of them.
    if (this.phase !== 'shot' || !(this.ports.guarded() || this.moving !== undefined)) this.generation += 1;
    this.forgetEchoes();
    this.equalShots = 0;
    this.reconciled = 0;
    this.known.clear();
    this.startCredit = undefined;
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

  /** The page itself went to another document: its picture is sent also when it looks the same, for the screens took the last one away. */
  documentReplaced(): void {
    this.shown = undefined;
    this.documentChanged();
  }

  /** A new document may render the same JPEG, but its clean scan and native history belong to the preceding document. */
  documentChanged(): void {
    this.generation += 1;
    this.touched();
    this.since = this.ports.now();
    this.previousNative = undefined;
    this.latest = undefined;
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
      if (this.phase === 'idle') this.look();
    }, wait);
  }

  /**
   * The page is quiet: take the picture. Once the budget is spent an ordinary page is only shot in a native state not yet looked at. A soft
   * picture is never the last one: a state that captures found twice to be the sharp picture last taken gets that picture again, with no
   * shot (so no redraw, so no loop); any other is shot.
   */
  private look(): void {
    const spent = this.equalShots >= EQUAL_SHOT_BUDGET;
    const soft = this.shown?.sharp === false;
    const looks = this.verified.get(this.latest ?? '') ?? 0;
    if (spent && this.ports.guarded()) this.reconcile();
    else if (!spent || looks < (soft ? SURE_LOOKS : 1)) void this.shoot();
    else if (soft && this.lastShotPixels !== undefined) this.sharpen(this.lastShotPixels);
  }

  private sharpen(pixels: string): void {
    this.ports.send(pixels, true);
    this.shown = { pixels, sharp: true };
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
    this.generation += 1;
    this.looks = 0;
    this.forgetReturn();
    if (this.ports.guarded()) {
      if (this.equalShots < EQUAL_SHOT_BUDGET) {
        this.cancel();
        void this.shoot();
      } else this.reconcile();
      return;
    }
    this.cancel();
    if (this.changes.size >= KNOWN_MAX) this.changes.clear();
    if (next.hash !== undefined) this.changes.add(next.hash);
    if (next.event !== undefined) {
      if (this.crispNow()) {
        this.moving = { event: next.event, hash: next.hash };
        void this.shoot();
      } else void this.native(next.event);
    } else if (this.ports.scale() > 1) this.arm(this.settle());
  }

  /** Whether this change is shot at the full pixels at once. Never twice for one that was refused, nor once shots find nothing new. */
  private crispNow(): boolean {
    const refused = this.refused;
    this.refused = false;
    return !refused && this.ports.crisp?.() === true && this.ports.scale() > 1 && this.equalShots < EQUAL_SHOT_BUDGET;
  }

  /** How long the page must be quiet before it is sharpened: never less than two frames of the pace the cast keeps. */
  private settle(): number {
    return Math.max(SHARP_SETTLE_MS, 2 * (this.ports.spacing?.() ?? 0));
  }

  private async native(event: T): Promise<void> {
    this.phase = 'native';
    const generation = this.generation;
    try {
      const pixels = await this.ports.native(event);
      if (!this.live() || generation !== this.generation) return;
      this.ports.send(pixels, false, event);
      this.shown = { pixels, sharp: false };
      // A page that answers every shot with a native state never seen, though its sharp picture stays the same, is shot ever more rarely.
      const tired = this.equalShots - EQUAL_SHOT_BUDGET - RECONCILE_BACKSTOP;
      if (this.ports.scale() > 1) this.arm(Math.max(this.settle(), tired * SHARP_RECONCILE_MS));
    } catch {
      if (this.live()) this.ports.withheld();
    } finally {
      if (this.live()) {
        this.phase = 'idle';
        this.drain();
      }
    }
  }

  /** The budget is spent on a guarded page: ONE reconciliation is pending at a time with a fixed deadline; later changes join it and never move it. */
  private reconcile(): void {
    // Nothing to look at, or the backstop is reached and this hash is one already seen: arm nothing.
    if (this.due || !this.unverified() || (this.reconciled >= RECONCILE_BACKSTOP && !this.fresh)) return;
    this.cancel();
    this.due = true;
    this.timer = this.ports.timers.set(() => {
      this.timer = undefined;
      this.due = false;
      // A state already looked at needs nothing; one that still differs gets this one shot, and the next waits a window again.
      if (this.live() && this.phase === 'idle' && this.unverified()) {
        this.reconciling = true;
        void this.shoot();
      }
    }, SHARP_RECONCILE_MS);
  }

  private unverified(): boolean {
    return this.latest !== undefined && !this.verified.has(this.latest);
  }

  private verify(hash: string | undefined): void {
    if (hash === undefined) return;
    // Least recently verified out: the newest checked stable state is always held.
    const looks = (this.verified.get(hash) ?? 0) + 1;
    this.verified.delete(hash);
    this.verified.set(hash, looks);
    for (const old of this.verified.keys()) {
      if (this.verified.size <= VERIFIED_MAX) break;
      this.verified.delete(old);
    }
  }

  /** Takes one look back. */
  private unverify(hash: string): void {
    const looks = (this.verified.get(hash) ?? 0) - 1;
    if (looks > 0) this.verified.set(hash, looks);
    else this.verified.delete(hash);
  }

  private async shoot(): Promise<void> {
    this.phase = 'shot';
    const sampled = this.latest;
    const mark = this.frames;
    const reconciliation = this.reconciling;
    this.reconciling = false;
    const exposure: Exposure = { start: this.ports.now(), sampled: sampled ?? '', redraws: 0 };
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
      this.equalShots = equal ? this.equalShots + 1 : 0;
      // Only a capture during which no native frame arrived is certain to have sampled the hash it began with.
      const steady = this.frames === mark;
      if (reconciliation) this.reconciled = equal ? this.reconciled + 1 : 0;
      if (!equal) {
        this.looks = 0;
        this.verified.clear();
        this.known.clear();
      }
      this.startCredit =
        equal && !steady && sampled !== undefined
          ? { hash: sampled, until: this.ports.now() + SHARP_RETURN_MS }
          : undefined;
      if (steady) this.verify(sampled);
      exposure.steady = steady && sampled !== undefined;
      if (equal) {
        // Equality is against the preceding screenshot, even when a late redraw put a native image on screen in between. That image
        // still needs its sharp replacement, but its validated redraw hashes must not keep postponing the confirmation forever.
        for (const hash of this.contentRedraws) this.echo(hash);
        if (this.previousNative !== undefined) this.echo(this.previousNative);
      }
      this.lastShotPixels = pixels;
      if (this.shown?.sharp !== true || pixels !== this.shown.pixels) {
        this.sharpen(pixels);
        if (!equal) this.contentRedraws = this.redraws;
        this.arm(SHARP_CONFIRM_MS);
      }
    } catch {
      if (this.live() && this.ports.guarded()) this.ports.withheld();
      else if (this.moving !== undefined && generation === this.generation) {
        // A document that came meanwhile has none of these: a change of the one before it is never sent.
        // A newer change that arrived meanwhile is the page now; without one, or with one taken for a redraw, this one still is.
        this.refused = true;
        if (this.pending === undefined || (this.pending.echo && !this.pending.forced))
          this.pending = { event: this.moving.event, hash: this.moving.hash, forced: true, echo: false };
      }
    } finally {
      this.moving = undefined;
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
      this.look();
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

  private forgetEchoes(): void {
    this.echoes.clear();
    this.exposures.length = 0;
    this.redraws = [];
    this.contentRedraws = [];
    this.lastShotPixels = undefined;
    this.suspect = undefined;
    this.verified.clear();
  }
}
