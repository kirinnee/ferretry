import type { StateDamage, StatePort } from '@ferretry/kernel/contract';
import { WARDEN_STOP_CHAINS, WARDEN_STOPS } from '../../contract/index.ts';
import type { StopChainsFile } from '../../contract/stops-state.ts';
import type { StopsMemory } from '../lib/stop-points.ts';

type Entries = StopChainsFile['entries'];

/**
 * What is wrong with the file itself, for good: it is made again. An `io` fault may pass by itself, and a `higher_format` file is a newer
 * build's after a step back, so those two are left alone and only said.
 */
const MENDABLE: ReadonlySet<StateDamage['reason']> = new Set(['unparsable', 'no_format', 'schema']);

/**
 * The open points of "every stop needs somebody who takes it over", kept in `state/warden/stops.json`, and the two chain facts of a stop
 * (`tellLeads`, `ownerHasItem`) in `state/warden/stop-chains.json` beside it, by stop key. `stops.json` is written EXACTLY in the shape the
 * build before reads (the facts are cut from every stop); the small file is written FIRST and never holds up a stop: one that cannot be
 * read or written is one line in the journal and the stops go on without the facts (no chain line, or the owner has one item more).
 */
export class StateStops {
  constructor(
    private readonly state: StatePort,
    /** One line for the journal when the small file could not be read or written. */
    private readonly note: (message: string) => void = () => undefined,
  ) {}

  /** The lines said since the file was last fine: none is said again at the next look (a standing fault is one fact, not one line every ten seconds). */
  private readonly said = new Set<string>();

  private say(message: string): void {
    if (this.said.has(message)) return;
    this.said.add(message);
    this.note(message);
  }

  /**
   * The small file only holds facts a plugin brings again with its next report of a stop, so a file that is damaged for good is removed and
   * made again (the port never writes over a damaged file). True when it is gone and the caller may try again.
   */
  private async mend(damage: StateDamage): Promise<boolean> {
    if (!MENDABLE.has(damage.reason)) {
      this.say(damage.sentence);
      return false;
    }
    try {
      await this.state.remove(WARDEN_STOP_CHAINS);
      this.say(`${damage.sentence} It is made again; a stop gets its chain facts back with its next report.`);
      return true;
    } catch (error) {
      this.say(error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  /** What is stored, the facts put back; a file that cannot be read THROWS, so nothing reads as "no stop" by mistake while it is damaged. */
  async read(): Promise<unknown> {
    const read = await this.state.read(WARDEN_STOPS);
    if (!read.ok) throw new Error(read.error.sentence);
    return await this.withFacts(read.value);
  }

  async write(memory: StopsMemory): Promise<void> {
    const points: Record<string, unknown> = {};
    const entries: Entries = {};
    for (const [key, point] of Object.entries(memory.points)) {
      const { tellLeads, ownerHasItem, ...stop } = point.stop;
      points[key] = { ...point, stop };
      if (tellLeads !== undefined || ownerHasItem === true)
        entries[key] = {
          ...(tellLeads === undefined ? {} : { tellLeads }),
          ...(ownerHasItem === true ? { ownerHasItem } : {}),
        };
    }
    // The facts of the stops that are still here, first: a cut between the two writes leaves an entry with no stop, which is harmless.
    try {
      const put = () => this.state.update(WARDEN_STOP_CHAINS, () => ({ format: 1 as const, entries }));
      let chains = await put();
      if (!chains.ok && (await this.mend(chains.error))) chains = await put();
      if (chains.ok) this.said.clear();
      else this.say(chains.error.sentence);
    } catch (error) {
      this.say(error instanceof Error ? error.message : String(error));
    }
    const written = await this.state.update(WARDEN_STOPS, () => ({ ...memory, points }) as never);
    if (!written.ok) throw new Error(written.error.sentence);
  }

  private async withFacts(raw: unknown): Promise<unknown> {
    const file = raw as { points?: Record<string, { stop?: object }> } | null | undefined;
    if (typeof file !== 'object' || file === null || typeof file.points !== 'object' || file.points === null)
      return raw;
    let entries: Entries = {};
    try {
      const chains = await this.state.read(WARDEN_STOP_CHAINS);
      if (chains.ok) {
        entries = chains.value?.entries ?? {};
        this.said.clear();
      } else await this.mend(chains.error);
    } catch (error) {
      this.say(error instanceof Error ? error.message : String(error));
    }
    const points = Object.fromEntries(
      Object.entries(file.points).map(([key, point]) => {
        const facts = entries[key];
        return [
          key,
          facts === undefined || typeof point?.stop !== 'object'
            ? point
            : { ...point, stop: { ...point.stop, ...facts } },
        ];
      }),
    );
    return { ...file, points };
  }
}
