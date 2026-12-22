import { holdsMaskMarker } from '@ferretry/core-vault/contract';
import { SerialQueue } from './serial-queue.ts';

/**
 * `refused`: offered, not yet allowed. `masked`: the text or the pane held a mask marker: never offered. `allowed`: the owner's
 * one permission. `used`: the allowance is SPENT (durable before the key). `pressed`: the Yes was seen to be typed.
 * `expired`: gone.
 */
type OverruleState = 'refused' | 'masked' | 'allowed' | 'used' | 'pressed' | 'expired';
interface CommandRefusal {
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
  /** The wall clock: only what is shown. */
  nowMs(): number;
  /** A clock that only goes forward: the 24 hours to allow and the 15 minutes of a grant are counted on it. */
  monotonicMs(): number;
  id(): string;
  launch(ferret: string): Promise<string | undefined>;
  digest(command: string): Promise<string>;
  mask(command: string): Promise<string>;
  /**
   * Ordinary mailbox delivery under a stable send id (a busy turn keeps the note in its existing queue), asked ONCE. Answers the
   * Mailbox's real outcome: `true` only for this send's own record, accepted or delivered and not withdrawn.
   */
  tell(ferret: string, text: string, refusal: string): Promise<boolean>;
}

const DAY = 24 * 60 * 60 * 1_000;
const ALLOWED_MS = 15 * 60 * 1_000;
/** The most rows and the most bytes of saved refusals; beyond either no overrule is offered. */
const MAX_ROWS = 1_024;
const MAX_BYTES = 512 * 1_024;
const REFUSED = 'This refusal is gone, already used, expired, or belongs to another launch.';

/** Whether a text holds a marker the Vault's maskers write (one list, theirs), or the form a secret reference shows. */
export const hasMaskMarker = (text: string): boolean => holdsMaskMarker(text) || text.includes('[secret:');

interface Eligible {
  readonly ferret: string;
  readonly launch: string;
  /** The ferret's launch count when this was made: an announcement since then ends it. */
  readonly generation: number;
  readonly until: number;
}

/**
 * Only a digest and masked display text are kept on disk, to SHOW. What may be allowed or pressed lives in MEMORY alone, on the
 * clock that only goes forward: a launch announced for a ferret drops it synchronously, and a daemon restart starts with none,
 * so a refusal or grant from before it is shown but never allowable. The durable transition to used always precedes the key.
 */
export class CommandOverrules {
  private readonly queue = new SerialQueue();
  private readonly eligible = new Map<string, Eligible>();
  private readonly grants = new Map<string, Eligible>();
  private readonly unused = new Map<string, Eligible>();
  /** Spent grants whose key is KNOWN not to have been sent, still to be written back to allowed: retried before any grant is matched or taken. */
  private readonly releasing = new Map<string, Eligible>();
  /**
   * One counter for the whole process that only goes up. A ferret's entry is its CURRENT incarnation's id: taken on first sight and on
   * every launch announcement, deleted when it leaves the roster. An absent entry matches nothing.
   */
  private counter = 0;
  private readonly launches = new Map<string, number>();
  constructor(private readonly ports: CommandOverrulePorts) {}

  /** The entry while its deadline has not passed; an expired one is deleted, never kept. */
  private live(map: Map<string, Eligible>, id: string): Eligible | undefined {
    const entry = map.get(id);
    if (entry === undefined) return undefined;
    const now = this.ports.monotonicMs();
    if (Number.isFinite(now) && now < entry.until && entry.generation === this.launches.get(entry.ferret)) return entry;
    map.delete(id);
    return undefined;
  }

  /** The ferret's incarnation id: read when a prompt is first observed (a first sight takes a new one), handed back to {@link remember}. */
  generation(ferret: string): number {
    const known = this.launches.get(ferret);
    if (known !== undefined) return known;
    this.launches.set(ferret, ++this.counter);
    return this.counter;
  }

  /** A refusal the owner may allow once; a masked one is kept with its reason and never offered. `undefined`: nothing kept. */
  /**
   * `generation` is the ferret's launch count when the prompt was OBSERVED ({@link CommandOverrules.generation}): a launch announced
   * since then, before this starts or at any step up to the write, drops the refusal.
   */
  remember(
    ferret: string,
    launch: string,
    command: string,
    masked: boolean,
    generation: number,
  ): Promise<string | undefined> {
    return this.queue.run(async () => {
      const current = (): boolean => generation === this.launches.get(ferret);
      if (!current() || (await this.ports.launch(ferret)) !== launch || !current()) return undefined;
      const digest = await this.ports.digest(command);
      const shown = await this.ports.mask(command);
      const rows = await this.ports.store.read();
      if (!current()) return undefined;
      // History is bounded in rows and in bytes; an unavailable receipt offers no overrule, never an implicit permission.
      const retained: Record<string, CommandRefusal> = Object.fromEntries(
        Object.entries(rows).filter(([, row]) => this.ports.nowMs() - row.at < 2 * DAY),
      );
      const id = this.ports.id();
      if (Object.hasOwn(retained, id)) throw new Error(REFUSED);
      const hidden = masked || shown !== command || hasMaskMarker(command) || hasMaskMarker(shown);
      retained[id] = {
        ferret,
        launch,
        digest,
        masked: shown,
        at: this.ports.nowMs(),
        state: hidden ? 'masked' : 'refused',
      };
      if (Object.keys(retained).length > MAX_ROWS || JSON.stringify(retained).length > MAX_BYTES || !current())
        return undefined;
      await this.ports.store.write(retained);
      // What the rows no longer hold leaves memory with them.
      for (const map of [this.eligible, this.grants, this.unused, this.releasing])
        for (const key of map.keys()) if (!(key in retained)) map.delete(key);
      // A launch announced while that write was pending leaves the refusal shown but never allowable.
      if (!hidden && current())
        this.eligible.set(id, { ferret, launch, generation, until: this.ports.monotonicMs() + DAY });
      return id;
    });
  }

  /** What a person sees: a refusal or grant this run holds no deadline for (an earlier run's, or a dropped one) reads as expired. */
  list() {
    return this.queue.run(async () => {
      const shown = [];
      for (const [id, row] of Object.entries(await this.ports.store.read())) {
        const map = row.state === 'refused' ? this.eligible : row.state === 'allowed' ? this.grants : undefined;
        const held = map?.get(id);
        const here =
          map !== undefined && held !== undefined && (await this.standing(row, held.generation, map, id)) === 'allowed';
        shown.push({
          id,
          ferret: row.ferret,
          command: row.masked,
          at: row.at,
          state: (row.state === 'refused' || row.state === 'allowed') && !here ? ('expired' as const) : row.state,
          ...(row.until === undefined ? {} : { until: row.until }),
        });
      }
      return shown;
    });
  }

  /**
   * Grants once, then tells the ferret ONCE, and answers with the Mailbox's real outcome and the grant's end: a note that could not
   * be sent leaves the grant running until then. Allowing a refusal again is refused: there is no second grant and no resend.
   */
  /**
   * The ONE read of whether a refusal or grant still stands, used by the list and by the answer to an allow: the ferret's handle must
   * be live (a stopped ferret has none), still the incarnation it was bound to, and its deadline not passed.
   */
  private async standing(
    row: { readonly ferret: string; readonly launch: string },
    generation: number,
    map: Map<string, Eligible>,
    id: string,
  ): Promise<'allowed' | 'stopped' | 'relaunched' | 'expired'> {
    // A handle that cannot be read is a ferret that cannot be vouched for: stopped, like the other readers of it.
    const launch = await this.ports.launch(row.ferret).catch(() => undefined);
    if (launch === undefined) return 'stopped';
    if (launch !== row.launch || generation !== this.launches.get(row.ferret)) return 'relaunched';
    return this.live(map, id) === undefined ? 'expired' : 'allowed';
  }

  allow(id: string): Promise<{
    readonly told: boolean;
    readonly until: number;
    readonly standing: 'allowed' | 'stopped' | 'relaunched' | 'expired';
  }> {
    return this.queue.run(async () => {
      const rows = await this.ports.store.read();
      const row = rows[id];
      if (row === undefined || (await this.ports.launch(row.ferret)) !== row.launch) throw new Error(REFUSED);
      const entry = row.state === 'refused' ? this.live(this.eligible, id) : undefined;
      if (entry === undefined || entry.launch !== row.launch) throw new Error(REFUSED);
      const now = this.ports.nowMs();
      const until = now + ALLOWED_MS;
      await this.ports.store.write({ ...rows, [id]: { ...row, state: 'allowed' as const, allowedAt: now, until } });
      // A launch announced during the write took the entry away: nothing is granted.
      const kept = this.live(this.eligible, id);
      if (kept === undefined) throw new Error(REFUSED);
      this.eligible.delete(id);
      this.grants.set(id, { ...kept, until: this.ports.monotonicMs() + ALLOWED_MS });
      const expiry = new Date(until).toISOString().slice(0, 16) + 'Z';
      const text = `The owner allowed this command once: ${row.masked}\nRun exactly this again, once, before ${expiry}. This holds only until then and only for this run of you; if you were restarted, ask again.`;
      const told = await this.ports.tell(row.ferret, text, id).catch(() => false);
      // Read AFTER the Mailbox settled, as the list reads it: a stop, a relaunch or the deadline meanwhile means it does not still run.
      return { told, until, standing: await this.standing(row, kept.generation, this.grants, id) };
    });
  }

  /** Writes back every known-unsent grant, silently. One that cannot be written stays pending. Runs inside the queue. */
  private async flush(): Promise<void> {
    if (this.releasing.size === 0) return;
    try {
      let rows = await this.ports.store.read();
      for (const id of [...this.releasing.keys()]) {
        // Past its deadline, relaunched or dropped: it is not given back, exactly as before.
        const grant = this.live(this.unused, id);
        if (grant === undefined) {
          this.releasing.delete(id);
          continue;
        }
        const row = rows[id];
        if (row?.state === 'used' && (await this.ports.launch(grant.ferret)) === grant.launch) {
          const written = { ...rows, [id]: { ...row, state: 'allowed' as const } };
          await this.ports.store.write(written);
          rows = written;
          // The exact deadline and launch it had: nothing is renewed.
          this.grants.set(id, grant);
        }
        this.releasing.delete(id);
        this.unused.delete(id);
      }
    } catch {
      // Still pending; the row stays `used`, so nothing can spend it meanwhile.
    }
  }

  matching(ferret: string, launch: string, command: string): Promise<string | undefined> {
    return this.queue.run(async () => {
      await this.flush();
      const digest = await this.ports.digest(command);
      const rows = await this.ports.store.read();
      return Object.entries(rows).find(([id, row]) => {
        const grant = this.live(this.grants, id);
        return (
          row.state === 'allowed' &&
          grant !== undefined &&
          grant.ferret === ferret &&
          grant.launch === launch &&
          row.ferret === ferret &&
          row.launch === launch &&
          row.digest === digest
        );
      })?.[0];
    });
  }

  /** Spends the allowance, in memory first and then durably, before any key. False: nothing is spent. */
  take(id: string, ferret: string, launch: string, command: string): Promise<boolean> {
    return this.queue.run(async () => {
      await this.flush();
      const rows = await this.ports.store.read();
      const row = rows[id];
      const digest = await this.ports.digest(command);
      const current = await this.ports.launch(ferret);
      const grant = this.live(this.grants, id);
      if (
        row?.state !== 'allowed' ||
        grant === undefined ||
        grant.ferret !== ferret ||
        grant.launch !== launch ||
        row.ferret !== ferret ||
        row.launch !== launch ||
        current !== launch ||
        row.digest !== digest
      )
        return false;
      this.grants.delete(id);
      await this.ports.store.write({ ...rows, [id]: { ...row, state: 'used' } });
      this.unused.set(id, grant);
      return this.ports.monotonicMs() < grant.until;
    });
  }

  /**
   * An outage refused the conditional key before it sent anything: the allowance is given back, silently. No deadline or launch is
   * renewed. If the write cannot be made now it stays a pending release, retried before any grant is matched or taken; it is never
   * thrown, and a key that may have been sent is never passed here.
   */
  restore(id: string): Promise<void> {
    return this.queue.run(async () => {
      const grant = this.live(this.unused, id);
      if (grant === undefined) return;
      this.releasing.set(id, grant);
      await this.flush();
    });
  }

  /** The Yes was typed for a spent allowance. */
  pressed(id: string): Promise<void> {
    this.unused.delete(id);
    this.releasing.delete(id);
    return this.queue.run(async () => {
      const rows = await this.ports.store.read();
      const row = rows[id];
      if (row?.state === 'used') await this.ports.store.write({ ...rows, [id]: { ...row, state: 'pressed' } });
    });
  }

  /** A launch was announced for this ferret: no open refusal or grant of it is honoured any more. Synchronous: no write is awaited. */
  dropFerret(ferret: string): void {
    this.launches.set(ferret, ++this.counter);
    for (const map of [this.eligible, this.grants, this.unused, this.releasing])
      for (const [id, entry] of map) if (entry.ferret === ferret) map.delete(id);
  }

  /** A ferret left the live roster: what is held for it, and its launch count, go. */
  forget(ferret: string): void {
    this.dropFerret(ferret);
    this.launches.delete(ferret);
  }
}
