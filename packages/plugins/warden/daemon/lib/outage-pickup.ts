/** One bounded pick-up after a proved outage closes. Unknown target facts never authorize admission. */
import type { Outage } from '../../contract/outages.ts';
import type { OutageStore } from './connectivity.ts';
import { fleetWaves } from './fleet-waves.ts';

const PICKUP_WINDOW_MS = 10 * 60_000;
const TURN_MARGIN_MS = 60_000;
type Pickup = NonNullable<Outage['pickups']>[number];

/** The ladder's optional companion to connectivity: a pick-up owns this ended turn's one nudge. */
export interface PickupGate {
  pickupOwns(ferret: string): Promise<boolean>;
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
  readonly question: boolean | undefined;
  readonly idle: boolean | undefined;
  readonly waiting: boolean;
  readonly working: boolean;
  readonly finished: boolean;
}

const cutAt = (outage: Outage, at: number | undefined): boolean =>
  outage.until !== undefined &&
  at !== undefined &&
  Number.isFinite(at) &&
  at >= outage.since - TURN_MARGIN_MS &&
  at <= outage.until;

/** A turn ended near the outage, and both the lifecycle and the live harness still prove it idle. */
export const cutTurn = (outage: Outage, reading: PickupReading | undefined): reading is PickupReading =>
  reading !== undefined &&
  reading.launch !== undefined &&
  reading.mode === 'auto' &&
  reading.state === 'idle' &&
  !reading.finished &&
  !reading.waiting &&
  !reading.working &&
  reading.held === false &&
  reading.question === false &&
  reading.idle === true &&
  cutAt(outage, reading.endedAt);

const inWindow = (outage: Outage, now: number): boolean =>
  outage.until !== undefined && now >= outage.until && now - outage.until <= PICKUP_WINDOW_MS;
const same = (pickup: Pickup, reading: PickupReading): boolean =>
  pickup.ferret === reading.id && pickup.launch === reading.launch && pickup.endedAt === reading.endedAt;
const records = (rows: readonly Outage[]): readonly Pickup[] => rows.flatMap(row => row.pickups ?? []);

/** Pending turns belong to pick-up during the window; accepted identities persist across outage rows. */
export const pickupOwnsTurn = (
  outages: readonly Outage[],
  id: string,
  endedAt: number | undefined,
  now: number,
  launch?: string,
): boolean =>
  records(outages).some(
    row => row.accepted === true && row.ferret === id && row.launch === launch && row.endedAt === endedAt,
  ) ||
  outages.some(
    outage =>
      cutAt(outage, endedAt) &&
      (inWindow(outage, now) || (outage.pickups === undefined && outage.pickedUp?.includes(id) === true)),
  );

export interface PickupPorts {
  /** The shared verdict's latest cut: memory only, never read back from network history. */
  recentCut(): { readonly since: number; readonly until?: number } | undefined;
  /** Pickup's own durable closed-cut copies and receipts, separate from the outage history. */
  readonly outages: OutageStore;
  fleet(): Promise<readonly string[]>;
  read(id: string): Promise<PickupReading | undefined>;
  settings(): Promise<{ readonly enabled: boolean; readonly waveSize: number; readonly waveGapMs: number }>;
  /** The ordinary ladder nudge. confirm rechecks pickup eligibility immediately before admission. */
  deliver(reading: PickupReading, sendId: string, confirm: () => Promise<boolean>): Promise<void>;
  /** The shared outage gate: definite offline withholds admission; unknown follows ordinary nudge policy. */
  onlineNow(): Promise<boolean>;
  /** No typing: reconcile a prior acceptance using its stable mailbox id. */
  accepted(id: string, sendId: string): Promise<boolean>;
  sendId(): string;
  /** Bulk planning stays outside the sweep lane; admission and delivery use the ordinary ladder's lane. */
  exclusive<T>(work: (current: () => boolean) => Promise<T>): Promise<T>;
  armed(): boolean;
  nowMs(): number;
}

export class OutagePickup {
  private running = false;
  private generation = 0;
  constructor(private readonly ports: PickupPorts) {}

  retire(): void {
    this.generation += 1;
  }

  /** One reserved wave per tick. Attempt age advances past refusals, while ancestry still orders every retry. */
  async batch(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    const generation = this.generation;
    const live = (): boolean => generation === this.generation && this.ports.armed();
    let sent = 0;
    try {
      const observed = this.ports.recentCut();
      let rows = await this.ports.outages.read();
      if (observed !== undefined) {
        if (!inWindow(observed, this.ports.nowMs()) || !live()) return 0;
        if (!rows.some(row => row.since === observed.since)) {
          rows = await this.ports.outages.update(all =>
            !live() || !inWindow(observed, this.ports.nowMs()) || all.some(row => row.since >= observed.since)
              ? all
              : [...all, { ...observed, pickups: [] }],
          );
        }
      }
      // A restart may resume a cut already copied by pickup; an uncopied network history row grants nothing.
      const outage = observed === undefined ? rows.at(-1) : rows.find(row => row.since === observed.since);
      if (outage === undefined || !inWindow(outage, this.ports.nowMs()) || !live()) return 0;
      const settings = await this.ports.settings();
      const waveAt = Math.max(...rows.map(row => row.waveAt ?? row.pickupAt ?? 0));
      if (!settings.enabled || this.ports.nowMs() - waveAt < settings.waveGapMs) return 0;
      const readings = await Promise.all(
        (await this.ports.fleet()).map(async id => await this.ports.read(id).catch(() => undefined)),
      );
      const previous = records(rows);
      const candidates = readings.filter(
        (r): r is PickupReading => cutTurn(outage, r) && !previous.some(p => same(p, r) && p.accepted === true),
      );
      const unreadable = new Set<string>();
      // Reconcile even if the recipient is now working or has disappeared from the idle fleet.
      for (const pending of previous.filter(p => p.accepted !== true)) {
        try {
          if (await this.ports.accepted(pending.ferret, pending.sendId)) await this.mark(pending, live);
        } catch {
          // An unknown receipt never authorizes a retry, but cannot hold independent later ferrets.
          unreadable.add(pending.sendId);
        }
      }
      const current = records(await this.ports.outages.read());
      const waiting = candidates.filter(
        r => !current.some(p => same(p, r) && (p.accepted === true || unreadable.has(p.sendId))),
      );
      const attemptAt = (r: PickupReading): number => current.find(p => same(p, r))?.attemptedAt ?? -Infinity;
      const oldest = Math.min(...waiting.map(attemptAt));
      // Complete a round before retries, then retry the oldest attempted wave. Never starve a later refusal.
      const round = waiting.filter(r => attemptAt(r) === oldest);
      const wave =
        fleetWaves(
          round.map(r => ({ ...r, at: r.endedAt })),
          Math.min(3, settings.waveSize),
        )[0] ?? [];
      let reserved = false;
      for (const candidate of wave) {
        if (!live() || !inWindow(outage, this.ports.nowMs())) break;
        if (!(await this.ports.onlineNow())) break;
        if (!(await this.ports.settings()).enabled || !live()) break;
        const old = current.find(p => same(p, candidate));
        const intent: Pickup = old ?? {
          ferret: candidate.id,
          launch: candidate.launch!,
          endedAt: candidate.endedAt!,
          sendId: this.ports.sendId(),
          attemptedAt: this.ports.nowMs(),
        };
        // Commit the gap and identity BEFORE any call which might type. A failed reservation sends nothing.
        let admitted = false;
        await this.ports.outages.update(all => {
          if (
            !live() ||
            !inWindow(outage, this.ports.nowMs()) ||
            all.at(-1)?.since !== outage.since ||
            records(all).some(p => same(p, candidate) && p.accepted === true)
          )
            return all;
          const lastWave = Math.max(...all.map(row => row.waveAt ?? row.pickupAt ?? 0));
          if (!reserved && this.ports.nowMs() - lastWave < settings.waveGapMs) return all;
          admitted = true;
          return all.map(row =>
            row.since !== outage.since
              ? row
              : {
                  ...row,
                  waveAt: this.ports.nowMs(),
                  pickups: [
                    ...(row.pickups ?? []).filter(p => !same(p, candidate)),
                    { ...intent, attemptedAt: this.ports.nowMs() },
                  ],
                },
          );
        });
        if (!admitted) break;
        reserved = true;
        // Examining a candidate spends its place in this round, even when its final idle proof refuses.
        const reading = await this.ports.read(candidate.id).catch(() => undefined);
        if (!cutTurn(outage, reading) || reading.endedAt !== candidate.endedAt || reading.launch !== candidate.launch)
          continue;
        let waveStopped = false;
        const confirm = async (): Promise<boolean> => {
          const latest = await this.ports.read(candidate.id).catch(() => undefined);
          const eligible =
            cutTurn(outage, latest) &&
            latest.launch === candidate.launch &&
            latest.endedAt === candidate.endedAt &&
            (await this.ports.settings()).enabled &&
            live() &&
            inWindow(outage, this.ports.nowMs());
          if (!eligible) return false;
          // Read the SAME connectivity gate as the ladder, after potentially slow eligibility reads.
          if (!(await this.ports.onlineNow())) {
            waveStopped = true;
            return false;
          }
          return live() && inWindow(outage, this.ports.nowMs());
        };
        try {
          await this.ports.exclusive(async current => {
            // A sweep may have held the lane since planning. Read the shared outage gate again once it is ours.
            if (!current() || !(await this.ports.onlineNow())) {
              waveStopped = true;
              return;
            }
            const authorized = async (): Promise<boolean> => current() && (await confirm()) && current();
            if (!(await authorized())) return;
            await this.ports.deliver(candidate, intent.sendId, authorized);
            await this.mark(intent, () => current() && live());
            if (current() && live()) sent += 1;
          });
        } catch {
          /* Unknown sends retain their stable id; refused candidates do not starve a later wave. */
        }
        if (waveStopped) break;
      }
      return sent;
    } catch {
      return sent;
    } finally {
      this.running = false;
    }
  }

  private async mark(intent: Pickup, live: () => boolean): Promise<void> {
    await this.ports.outages.update(rows => {
      if (!live()) return rows;
      return rows.map(row =>
        row.pickups?.some(p => p.sendId === intent.sendId) !== true
          ? row
          : {
              ...row,
              pickups: row.pickups.map(p => (p.sendId === intent.sendId ? { ...p, accepted: true } : p)),
              pickedUp: [...new Set([...(row.pickedUp ?? []), intent.ferret])],
              pickupAt: this.ports.nowMs(),
            },
      );
    });
  }
}
