import { SerialQueue } from './serial-queue.ts';

export type OverruleState = 'refused' | 'allowed' | 'used' | 'expired';
export interface CommandRefusal {
  readonly ferret: string;
  readonly launch: string;
  readonly digest: string;
  readonly masked: string;
  readonly at: number;
  readonly state: OverruleState;
  readonly allowedAt?: number;
  readonly until?: number;
}
export type CommandRefusals = Readonly<Record<string, CommandRefusal>>;
export interface CommandOverrulePorts {
  readonly store: { read(): Promise<CommandRefusals>; write(rows: CommandRefusals): Promise<void> };
  nowMs(): number;
  id(): string;
  launch(ferret: string): Promise<string | undefined>;
  digest(command: string): Promise<string>;
  mask(command: string): Promise<string>;
  /** Ordinary mailbox delivery; a busy turn keeps the note in its existing queue. */
  tell(ferret: string, text: string, refusal: string): Promise<void>;
}

const DAY = 24 * 60 * 60 * 1_000;
const ALLOWED_MS = 15 * 60 * 1_000;
const REFUSED = 'This refusal is gone, already used, expired, or belongs to another launch.';

/** Only a digest and masked display text are kept. The durable transition to used always precedes the key. */
export class CommandOverrules {
  private readonly queue = new SerialQueue();
  constructor(private readonly ports: CommandOverrulePorts) {}

  private async rows(): Promise<Record<string, CommandRefusal>> {
    const before = await this.ports.store.read();
    const rows = { ...before };
    const now = this.ports.nowMs();
    if (!Number.isFinite(now)) throw new Error(REFUSED);
    for (const [id, row] of Object.entries(rows)) {
      if (row.state === 'used' || row.state === 'expired') continue;
      const until = row.state === 'allowed' ? row.until : row.at + DAY;
      if (now < row.at || until === undefined || now >= until || (await this.ports.launch(row.ferret)) !== row.launch)
        rows[id] = { ...row, state: 'expired' };
    }
    if (JSON.stringify(rows) !== JSON.stringify(before)) await this.ports.store.write(rows);
    return rows;
  }

  remember(ferret: string, launch: string, command: string): Promise<string | undefined> {
    return this.queue.run(async () => {
      if ((await this.ports.launch(ferret)) !== launch) return undefined;
      const digest = await this.ports.digest(command);
      const masked = await this.ports.mask(command);
      const rows = await this.rows();
      // History is bounded; an unavailable receipt offers no overrule, never an implicit permission.
      const retained = Object.fromEntries(
        Object.entries(rows).filter(([, row]) => this.ports.nowMs() - row.at < 2 * DAY),
      );
      if (Object.keys(retained).length >= 1_024) return undefined;
      const id = this.ports.id();
      if (Object.hasOwn(retained, id)) throw new Error(REFUSED);
      retained[id] = { ferret, launch, digest, masked, at: this.ports.nowMs(), state: 'refused' };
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
      })),
    );
  }

  allow(id: string): Promise<void> {
    return this.queue.run(async () => {
      const rows = await this.rows();
      const row = rows[id];
      if (row?.state !== 'refused' && row?.state !== 'allowed') throw new Error(REFUSED);
      const now = this.ports.nowMs();
      if (row.state === 'refused')
        await this.ports.store.write({
          ...rows,
          [id]: { ...row, state: 'allowed', allowedAt: now, until: now + ALLOWED_MS },
        });
      // The permission is already durable. A failed mailbox delivery never grants a second one.
      await this.ports.tell(
        row.ferret,
        `The owner allowed this command once: ${row.masked}\nRun exactly this again, once. The permission lasts 15 minutes, only in this launch.`,
        id,
      );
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
}
