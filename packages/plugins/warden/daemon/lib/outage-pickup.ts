/**
 * One bounded pick-up after a proved outage closes. Unknown target facts never authorize admission.
 *
 * It keeps NO durable state. The trigger is the shared verdict's in-memory closed cut, so a daemon that restarted has
 * no cut and sends nothing. Everything it remembers (identities, stable send ids, wave time, receipts) lives in this
 * object, for as long as a cut it could match is inside the pick-up window.
 */

import { fleetWaves } from './fleet-waves.ts';

const PICKUP_WINDOW_MS = 10 * 60_000;
const TURN_MARGIN_MS = 60_000;
/** One overall deadline for an admission: past it the sweep lane is released and the attempt can never send. */
export const ADMISSION_DEADLINE_MS = 20_000;

/** A closed internet cut, as the shared verdict saw it. */
interface Cut {
  readonly since: number;
  readonly until: number;
}
/**
 * One launch of one ferret, owed by a cut AND by the ended turn it was sent for: either one is enough to say it was
 * picked up, because two cuts (the 60 s margin) can owe the very same ended turn.
 */
interface Pickup {
  readonly ferret: string;
  readonly launch: string;
  /** `since` of EVERY cut that could owe it when it was reserved: a ferret can be owed by several closed cuts. */
  readonly cuts: readonly number[];
  readonly endedAt: number;
  readonly sendId: string;
  readonly attemptedAt: number;
  readonly accepted: boolean;
}

/** The live reading, including the owner's surfaces and the harness's own idle proof. Undefined facts refuse. */
export interface PickupReading {
  readonly id: string;
  readonly launch?: string;
  readonly parent?: string;
  readonly mode?: string;
  readonly state: string;
  readonly endedAt?: number;
  readonly held: boolean | undefined;
  /**
   * Whether the liveness monitor has looked at the ferret at all. A ferret it has not looked at yet is refused by the ladder's
   * fresh look ("it has not been watched yet") without a send, so it is not a candidate yet: no attempt is spent on it and no
   * pending record is left behind. Absent: not judged.
   */
  readonly watched?: boolean;
  readonly question: boolean | undefined;
  readonly idle: boolean | undefined;
  readonly waiting: boolean;
  readonly working: boolean;
  readonly finished: boolean;
}

/** What the ordinary ladder is handed with one admission: the LAST check, and whether the attempt is still allowed to act. */
interface PickupAuthority {
  /** Re-reads eligibility; the ladder runs it after its intent write and late gate, immediately before the Mailbox submit. */
  confirm(): Promise<boolean>;
  /** False once the admission deadline passed, the daemon stopped or the lane was lost: nothing may be sent or written. */
  open(): boolean;
}

const cutAt = (cut: Cut, at: number | undefined): boolean =>
  at !== undefined && Number.isFinite(at) && at >= cut.since - TURN_MARGIN_MS && at <= cut.until;

/** A turn ended near the outage, and both the lifecycle and the live harness still prove it idle. */
export const cutTurn = (cut: Cut, reading: PickupReading | undefined): reading is PickupReading =>
  reading !== undefined &&
  reading.launch !== undefined &&
  reading.mode === 'auto' &&
  reading.watched !== false &&
  reading.state === 'idle' &&
  !reading.finished &&
  !reading.waiting &&
  !reading.working &&
  reading.held === false &&
  reading.question === false &&
  reading.idle === true &&
  cutAt(cut, reading.endedAt);

const inWindow = (cut: Cut, now: number): boolean => now >= cut.until && now - cut.until <= PICKUP_WINDOW_MS;
const same = (pickup: Pickup, reading: PickupReading, cut: Cut | undefined): boolean =>
  pickup.ferret === reading.id &&
  pickup.launch === reading.launch &&
  (pickup.endedAt === reading.endedAt || (cut !== undefined && pickup.cuts.includes(cut.since)));

export interface PickupPorts {
  /** The shared verdict's latest cut: memory only, never read back from network history. */
  recentCut(): { readonly since: number; readonly until?: number } | undefined;
  fleet(): Promise<readonly string[]>;
  read(id: string): Promise<PickupReading | undefined>;
  settings(): Promise<{ readonly enabled: boolean; readonly waveSize: number; readonly waveGapMs: number }>;
  /** The ordinary ladder nudge, with this authority carried in as its last check. */
  deliver(reading: PickupReading, sendId: string, authority: PickupAuthority): Promise<void>;
  /** The shared outage gate: definite offline withholds admission; unknown follows ordinary nudge policy. */
  onlineNow(): Promise<boolean>;
  /** No typing: reconcile a prior acceptance using its stable mailbox id. */
  accepted(id: string, sendId: string): Promise<boolean>;
  sendId(): string;
  /** Bulk planning stays outside the sweep lane; admission and delivery use the ordinary ladder's lane. */
  exclusive<T>(work: (current: () => boolean) => Promise<T>): Promise<T>;
  /** Runs `action` once after `ms`; the returned function cancels it. */
  after(ms: number, action: () => void): () => void;
  armed(): boolean;
  nowMs(): number;
}

export class OutagePickup {
  private running = false;
  private generation = 0;
  private cuts: readonly Cut[] = [];
  /** `since` of the last cut taken: one that was dropped is never taken again, even if the clock goes back into it. */
  private taken: number | undefined;
  private records: readonly Pickup[] = [];
  private waveAt = Number.NEGATIVE_INFINITY;
  constructor(private readonly ports: PickupPorts) {}

  /** Forgets everything it remembered; a batch already running can no longer act. */
  retire(): void {
    this.generation += 1;
    this.cuts = [];
    this.taken = undefined;
    this.records = [];
    this.waveAt = Number.NEGATIVE_INFINITY;
  }

  /** One wave per tick. Attempt age advances past refusals, while ancestry still orders every retry. */
  async batch(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    const generation = this.generation;
    const live = (): boolean => generation === this.generation && this.ports.armed();
    let sent = 0;
    try {
      const observed = this.ports.recentCut();
      if (observed !== undefined && observed.until === undefined) return 0; // the internet is down right now
      if (observed?.until !== undefined && observed.since !== this.taken) {
        this.taken = observed.since;
        // A newer cut forgets an older one whose close now lies in the future: the clock stepped back past it.
        this.cuts = [
          ...this.cuts.filter(cut => cut.until <= this.ports.nowMs()),
          { since: observed.since, until: observed.until },
        ];
      }
      // Forget what no cut still in its window could match. A cut is dropped only once its window is over, never
      // because the clock reads earlier than its close: a backward step sends nothing but must not forget a send.
      this.cuts = this.cuts.filter(cut => this.ports.nowMs() - cut.until <= PICKUP_WINDOW_MS);
      // A record stays while a kept cut owes it. Each ferret's NEWEST record also stays (one small row per ferret, until
      // retire()), so a step back or a jump ahead that dropped its cut cannot let a later flap owe the same turn again.
      this.records = this.records.filter(
        row =>
          this.cuts.some(cut => row.cuts.includes(cut.since) || cutAt(cut, row.endedAt)) ||
          this.records.findLast(other => other.ferret === row.ferret) === row,
      );
      if (this.cuts.length === 0 || !live()) return 0;
      const cutOf = (reading: PickupReading | undefined): Cut | undefined =>
        this.cuts.find(cut => inWindow(cut, this.ports.nowMs()) && cutTurn(cut, reading));
      const settings = await this.ports.settings();
      if (!settings.enabled || this.ports.nowMs() - this.waveAt < settings.waveGapMs) return 0;
      const readings = await Promise.all(
        (await this.ports.fleet()).map(async id => await this.ports.read(id).catch(() => undefined)),
      );
      const candidates = readings.filter(
        (r): r is PickupReading =>
          r !== undefined &&
          cutOf(r) !== undefined &&
          !this.records.some(row => same(row, r, cutOf(r)) && row.accepted),
      );
      const unreadable = new Set<string>();
      // Reconcile even if the recipient is now working or has disappeared from the idle fleet.
      for (const pending of this.records.filter(row => !row.accepted)) {
        try {
          if (await this.ports.accepted(pending.ferret, pending.sendId)) this.settle(pending.sendId, live);
        } catch {
          // An unknown receipt never authorizes a retry, but cannot hold independent later ferrets.
          unreadable.add(pending.sendId);
        }
      }
      const waiting = candidates.filter(
        r => !this.records.some(row => same(row, r, cutOf(r)) && (row.accepted || unreadable.has(row.sendId))),
      );
      const attemptAt = (r: PickupReading): number =>
        this.records.find(row => same(row, r, cutOf(r)))?.attemptedAt ?? -Infinity;
      const oldest = Math.min(...waiting.map(attemptAt));
      // Complete a round before retries, then retry the oldest attempted wave. Never starve a later refusal.
      const round = waiting.filter(r => attemptAt(r) === oldest);
      const wave =
        fleetWaves(
          round.map(r => ({ ...r, at: r.endedAt })),
          Math.min(3, settings.waveSize),
        )[0] ?? [];
      if (wave.length > 0) this.waveAt = this.ports.nowMs();
      for (const candidate of wave) {
        if (!live() || this.cuts.every(cut => !inWindow(cut, this.ports.nowMs()))) break;
        if (!(await this.ports.onlineNow())) break;
        if (!(await this.ports.settings()).enabled || !live()) break;
        // Remember the identity and its stable id BEFORE any call which might type; a retry reuses it.
        const cut = cutOf(candidate);
        if (cut === undefined) continue;
        const old = this.records.find(row => same(row, candidate, cut));
        const latest = this.ports.recentCut();
        const intent: Pickup = {
          ferret: candidate.id,
          launch: candidate.launch!,
          cuts: [
            ...new Set([
              ...(old?.cuts ?? []),
              ...this.cuts.map(held => held.since),
              ...(latest?.until === undefined ? [] : [latest.since]),
            ]),
          ],
          endedAt: candidate.endedAt!,
          sendId: old?.sendId ?? this.ports.sendId(),
          attemptedAt: this.ports.nowMs(),
          accepted: false,
        };
        this.records = [...this.records.filter(row => row.sendId !== intent.sendId), intent];
        // Examining a candidate spends its place in this round, even when its final idle proof refuses.
        const reading = await this.ports.read(candidate.id).catch(() => undefined);
        if (
          reading === undefined ||
          cutOf(reading) === undefined ||
          reading.endedAt !== candidate.endedAt ||
          reading.launch !== candidate.launch
        )
          continue;
        const outcome = await this.admit(candidate, intent, live, cutOf);
        if (outcome === 'sent') sent += 1;
        if (outcome === 'stopped') break;
      }
      return sent;
    } catch {
      return sent;
    } finally {
      this.running = false;
    }
  }

  /**
   * One admission under ONE overall deadline. At expiry the sweep lane is released and the attempt is fenced: its late
   * completion can neither send nor write. The next eligible ferret still gets its turn.
   */
  private async admit(
    candidate: PickupReading,
    intent: Pickup,
    live: () => boolean,
    cutOf: (reading: PickupReading | undefined) => Cut | undefined,
  ): Promise<'sent' | 'refused' | 'stopped'> {
    let fenced = false;
    let expire: () => void = () => {};
    const expired = new Promise<'expired'>(resolve => {
      expire = () => resolve('expired');
    });
    const cancel = this.ports.after(ADMISSION_DEADLINE_MS, () => {
      fenced = true;
      expire();
    });
    let stopped = false;
    let sent = false;
    const work = async (current: () => boolean): Promise<void> => {
      const open = (): boolean => !fenced && current() && live();
      if (!open() || !(await this.ports.onlineNow())) {
        stopped = true;
        return;
      }
      const confirm = async (): Promise<boolean> => {
        if (!open()) return false;
        const latest = await this.ports.read(candidate.id).catch(() => undefined);
        const eligible =
          latest !== undefined &&
          cutOf(latest) !== undefined &&
          latest.launch === candidate.launch &&
          latest.endedAt === candidate.endedAt &&
          (await this.ports.settings()).enabled &&
          open();
        if (!eligible) return false;
        // Read the SAME connectivity gate as the ladder, after potentially slow eligibility reads.
        if (!(await this.ports.onlineNow())) {
          stopped = true;
          return false;
        }
        // A cut can begin or end while this admission waited: never send into an open one, and name a closed one.
        const seen = this.ports.recentCut();
        if (!open() || (seen !== undefined && seen.until === undefined)) return false;
        if (seen !== undefined)
          this.records = this.records.map(row =>
            row.sendId === intent.sendId ? { ...row, cuts: [...new Set([...row.cuts, seen.since])] } : row,
          );
        return true;
      };
      if (!(await confirm())) return;
      await this.ports.deliver(candidate, intent.sendId, { confirm, open });
      if (open()) {
        this.settle(intent.sendId, live);
        sent = true;
      }
    };
    try {
      // The deadline wraps the wait for the lane too: a sweep that never lets go cannot hold the rest of the wave.
      await Promise.race([
        this.ports.exclusive(async current => await Promise.race([work(current), expired])),
        expired,
      ]);
    } catch {
      /* Unknown sends retain their stable id; refused candidates do not starve a later wave. */
    } finally {
      cancel();
      fenced = true;
    }
    return stopped ? 'stopped' : sent ? 'sent' : 'refused';
  }

  private settle(sendId: string, live: () => boolean): void {
    if (!live()) return;
    this.records = this.records.map(row => (row.sendId === sendId ? { ...row, accepted: true } : row));
  }
}
