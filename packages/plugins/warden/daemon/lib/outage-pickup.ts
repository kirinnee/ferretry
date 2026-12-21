/** One bounded pick-up after a proved outage closes. Unknown state is never permission to type. */
import type { Outage } from '../../contract/outages.ts';
import type { OutageStore } from './connectivity.ts';
import { fleetWaves } from './fleet-waves.ts';

const PICKUP_WINDOW_MS = 10 * 60_000;
const TURN_MARGIN_MS = 60_000;

/** The ladder's optional companion to connectivity: a pick-up owns this ended turn's one nudge. */
export interface PickupGate {
  pickupOwns(ferret: string): Promise<boolean>;
}

/** The live reading, including the owner's surfaces and the harness's own idle proof. Undefined facts refuse. */
export interface PickupReading {
  readonly id: string;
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

/** The ladder yields while the pick-up is pending, and for the same ended turn after it was accepted. A new turn releases it. */
export const pickupOwnsTurn = (
  outages: readonly Outage[],
  id: string,
  endedAt: number | undefined,
  now: number,
): boolean =>
  outages.some(outage => cutAt(outage, endedAt) && (inWindow(outage, now) || outage.pickedUp?.includes(id) === true));

export interface PickupPorts {
  readonly outages: OutageStore;
  fleet(): Promise<readonly string[]>;
  read(id: string): Promise<PickupReading | undefined>;
  settings(): Promise<{ readonly enabled: boolean; readonly waveSize: number; readonly waveGapMs: number }>;
  /** The ordinary Warden say path, with Mailbox's durable idempotency key; a refusal throws. */
  deliver(id: string, sendId: string): Promise<void>;
  offlineNow(): Promise<boolean>;
  armed(): boolean;
  nowMs(): number;
}

export class OutagePickup {
  private running = false;

  constructor(private readonly ports: PickupPorts) {}

  /** One wave per tick, serialized with the ordinary ladder by the caller. A failed read/send leaves that ferret unmarked. */
  async batch(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let sent = 0;
    try {
      const rows = await this.ports.outages.read();
      const outage = rows.at(-1);
      if (outage === undefined || !inWindow(outage, this.ports.nowMs()) || !this.ports.armed()) return 0;
      const settings = await this.ports.settings();
      if (
        !settings.enabled ||
        (outage.pickupAt !== undefined && this.ports.nowMs() - outage.pickupAt < settings.waveGapMs)
      )
        return 0;
      const readings = await Promise.all(
        (await this.ports.fleet()).map(async id => await this.ports.read(id).catch(() => undefined)),
      );
      const candidates = readings.filter(
        (r): r is PickupReading => cutTurn(outage, r) && !outage.pickedUp?.includes(r.id),
      );
      const wave =
        fleetWaves(
          candidates.map(r => ({ ...r, at: r.endedAt })),
          Math.min(3, settings.waveSize),
        )[0] ?? [];
      for (const candidate of wave) {
        if (!this.ports.armed() || !inWindow(outage, this.ports.nowMs())) break;
        // The probe may take seconds: read the live state AFTER it, never type on a pre-probe reading.
        if (await this.ports.offlineNow()) break;
        const reading = await this.ports.read(candidate.id).catch(() => undefined);
        if (!cutTurn(outage, reading) || reading?.endedAt !== candidate.endedAt) continue;
        const allowed = await this.ports.settings();
        if (!allowed.enabled) break;
        if (!this.ports.armed() || !inWindow(outage, this.ports.nowMs())) break;
        try {
          await this.ports.deliver(candidate.id, `outage-${outage.since}-${candidate.id}`);
        } catch {
          // A refused or unknown send is tried under the SAME id later; it does not hold the rest of this wave.
          continue;
        }
        // AFTER the send, in one ledger transaction. Repeating this id after a crash returns the same mailbox message.
        await this.ports.outages.update(current =>
          current.map(row =>
            row.since !== outage.since
              ? row
              : {
                  ...row,
                  pickedUp: [...new Set([...(row.pickedUp ?? []), candidate.id])],
                  pickupAt: this.ports.nowMs(),
                },
          ),
        );
        sent += 1;
      }
      return sent;
    } catch {
      return sent;
    } finally {
      this.running = false;
    }
  }
}
