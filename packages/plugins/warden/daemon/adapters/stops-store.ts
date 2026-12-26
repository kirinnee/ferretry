import type { StatePort } from '@ferretry/kernel/contract';
import { WARDEN_STOP_CHAINS, WARDEN_STOPS } from '../../contract/index.ts';
import type { StopChainsFile } from '../../contract/stops-state.ts';
import type { StopsMemory } from '../lib/stop-points.ts';

type Entries = StopChainsFile['entries'];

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
      const chains = await this.state.update(WARDEN_STOP_CHAINS, () => ({ format: 1 as const, entries }));
      if (!chains.ok) this.note(chains.error.sentence);
    } catch (error) {
      this.note(error instanceof Error ? error.message : String(error));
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
      if (chains.ok) entries = chains.value?.entries ?? {};
      else this.note(chains.error.sentence);
    } catch (error) {
      this.note(error instanceof Error ? error.message : String(error));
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
