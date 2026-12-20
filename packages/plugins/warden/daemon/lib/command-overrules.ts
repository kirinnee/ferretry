import { randomUUID } from 'node:crypto';
import { SerialQueue } from './serial-queue.ts';

/**
 * `refused`: offered, not yet allowed. `masked`: held hidden text, never offered. `allowed`: the owner's one permission.
 * `used`: the allowance is SPENT (durable before the key). `pressed`: the Yes was seen to be typed. `expired`: gone.
 */
type OverruleState = 'refused' | 'masked' | 'allowed' | 'used' | 'pressed' | 'expired';
export interface CommandRefusal {
  readonly ferret: string;
  readonly launch: string;
  readonly digest: string;
  readonly masked: string;
  readonly at: number;
  readonly state: OverruleState;
  readonly allowedAt?: number;
  readonly until?: number;
  /** The daemon run that allowed it: a grant of an earlier run is never honoured (fail closed at a restart). */
  readonly boot?: string;
  /** The retry note reached the ferret's Mailbox. */
  readonly told?: boolean;
}
export type CommandRefusals = Readonly<Record<string, CommandRefusal>>;
export interface CommandOverrulePorts {
  readonly store: { read(): Promise<CommandRefusals>; write(rows: CommandRefusals): Promise<void> };
  /** The wall clock: only the 24 hours to allow, and what is shown. */
  nowMs(): number;
  /** A clock that only goes forward: the 15 minutes of a grant are counted on it. */
  monotonicMs(): number;
  id(): string;
  launch(ferret: string): Promise<string | undefined>;
  digest(command: string): Promise<string>;
  mask(command: string): Promise<string>;
  /** Ordinary mailbox delivery under a stable send id; a busy turn keeps the note in its existing queue. */
  tell(ferret: string, text: string, refusal: string): Promise<void>;
}

const DAY = 24 * 60 * 60 * 1_000;
const ALLOWED_MS = 15 * 60 * 1_000;
/** The most rows and the most bytes of saved refusals; beyond either no overrule is offered. */
const MAX_ROWS = 1_024;
const MAX_BYTES = 512 * 1_024;
const REFUSED = 'This refusal is gone, already used, expired, or belongs to another launch.';

/** Only a digest and masked display text are kept. The durable transition to used always precedes the key. */
export class CommandOverrules {
  private readonly queue = new SerialQueue();
  /** This daemon run, and the forward-only deadline of each grant it made. Neither is saved. */
  private readonly boot: string;
  private readonly deadlines = new Map<string, number>();
  constructor(
    private readonly ports: CommandOverrulePorts,
    boot: string = randomUUID(),
  ) {
    this.boot = boot;
  }

  private async rows(): Promise<Record<string, CommandRefusal>> {
    const before = await this.ports.store.read();
    const rows = { ...before };
    const now = this.ports.nowMs();
    const mono = this.ports.monotonicMs();
    if (!Number.isFinite(now) || !Number.isFinite(mono)) throw new Error(REFUSED);
    for (const [id, row] of Object.entries(rows)) {
      if (row.state === 'used' || row.state === 'pressed' || row.state === 'expired') continue;
      const open =
        row.state === 'allowed'
          ? row.boot === this.boot && mono < (this.deadlines.get(id) ?? Number.NEGATIVE_INFINITY)
          : now >= row.at && now < row.at + DAY;
      if (!open || (await this.ports.launch(row.ferret)) !== row.launch) rows[id] = { ...row, state: 'expired' };
    }
    if (JSON.stringify(rows) !== JSON.stringify(before)) await this.ports.store.write(rows);
    return rows;
  }

  /** A refusal the owner may allow once; a masked one is kept with its reason and never offered. `undefined`: nothing kept. */
  remember(ferret: string, launch: string, command: string): Promise<string | undefined> {
    return this.queue.run(async () => {
      if ((await this.ports.launch(ferret)) !== launch) return undefined;
      const digest = await this.ports.digest(command);
      const masked = await this.ports.mask(command);
      const rows = await this.rows();
      // History is bounded in rows and in bytes; an unavailable receipt offers no overrule, never an implicit permission.
      const retained = Object.fromEntries(
        Object.entries(rows).filter(([, row]) => this.ports.nowMs() - row.at < 2 * DAY),
      );
      const id = this.ports.id();
      if (Object.hasOwn(retained, id)) throw new Error(REFUSED);
      retained[id] = {
        ferret,
        launch,
        digest,
        masked,
        at: this.ports.nowMs(),
        state: masked === command ? 'refused' : 'masked',
      };
      if (Object.keys(retained).length > MAX_ROWS || JSON.stringify(retained).length > MAX_BYTES) return undefined;
      await this.ports.store.write(retained);
      return id;
    });
  }

  list() {
    return this.queue.run(async () =>
      Object.entries(await this.rows()).map(([id, row]) => ({
        id,
        ferret: row.ferret,
        command: row.masked,
        at: row.at,
        state: row.state,
        ...(row.until === undefined ? {} : { until: row.until }),
        ...(row.told === undefined ? {} : { told: row.told }),
      })),
    );
  }

  /**
   * Grants once, then tells the ferret. A note that could not be sent leaves the grant in force and `told: false`; allowing
   * again retries the note under the same send id and never grants a second time.
   */
  allow(id: string): Promise<{ readonly told: boolean }> {
    return this.queue.run(async () => {
      const rows = await this.rows();
      const row = rows[id];
      if (row?.state !== 'refused' && row?.state !== 'allowed') throw new Error(REFUSED);
      if (row.state === 'allowed' && row.told === true) return { told: true };
      let current = row;
      if (row.state === 'refused') {
        const now = this.ports.nowMs();
        current = { ...row, state: 'allowed', allowedAt: now, until: now + ALLOWED_MS, boot: this.boot, told: false };
        this.deadlines.set(id, this.ports.monotonicMs() + ALLOWED_MS);
        await this.ports.store.write({ ...rows, [id]: current });
      }
      try {
        await this.ports.tell(
          row.ferret,
          `The owner allowed this command once: ${row.masked}\nRun exactly this again, once. The permission lasts 15 minutes, only in this launch.`,
          id,
        );
      } catch {
        return { told: false };
      }
      await this.ports.store.write({ ...rows, [id]: { ...current, told: true } });
      return { told: true };
    });
  }

  matching(ferret: string, launch: string, command: string): Promise<string | undefined> {
    return this.queue.run(async () => {
      const digest = await this.ports.digest(command);
      return Object.entries(await this.rows()).find(
        ([, row]) => row.state === 'allowed' && row.ferret === ferret && row.launch === launch && row.digest === digest,
      )?.[0];
    });
  }

  /** Spends the allowance, durably, before any key. False: nothing is spent. */
  take(id: string, ferret: string, launch: string, command: string): Promise<boolean> {
    return this.queue.run(async () => {
      const rows = await this.rows();
      const row = rows[id];
      if (
        row?.state !== 'allowed' ||
        row.ferret !== ferret ||
        row.launch !== launch ||
        row.digest !== (await this.ports.digest(command))
      )
        return false;
      await this.ports.store.write({ ...rows, [id]: { ...row, state: 'used' } });
      return true;
    });
  }

  /** The Yes was typed for a spent allowance. */
  pressed(id: string): Promise<void> {
    return this.queue.run(async () => {
      const rows = await this.ports.store.read();
      const row = rows[id];
      if (row?.state === 'used') await this.ports.store.write({ ...rows, [id]: { ...row, state: 'pressed' } });
    });
  }

  /** A launch was announced for this ferret: no open refusal or grant of it survives into the new launch. */
  dropFerret(ferret: string): Promise<void> {
    return this.queue.run(async () => {
      const rows = await this.ports.store.read();
      const next = Object.fromEntries(
        Object.entries(rows).map(([id, row]) => [
          id,
          row.ferret === ferret && (row.state === 'refused' || row.state === 'masked' || row.state === 'allowed')
            ? { ...row, state: 'expired' as const }
            : row,
        ]),
      );
      if (JSON.stringify(next) !== JSON.stringify(rows)) await this.ports.store.write(next);
    });
  }
}
