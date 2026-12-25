import type { StatePort } from '@ferretry/kernel/contract';
import { WARDEN_STOPS } from '../../contract/index.ts';
import type { StopsMemory } from '../lib/stop-points.ts';


/** The open points of "every stop needs somebody who takes it over", kept in `state/warden/stops.json`. */
export class StateStops {
  constructor(private readonly state: StatePort) {}

  /** What is stored; a file that cannot be read THROWS, so nothing reads as "no stop" by mistake while it is damaged. */
  async read(): Promise<unknown> {
    const read = await this.state.read(WARDEN_STOPS);
    if (!read.ok) throw new Error(read.error.sentence);
    return read.value;
  }

  async write(memory: StopsMemory): Promise<void> {
    const written = await this.state.update(WARDEN_STOPS, () => memory);
    if (!written.ok) throw new Error(written.error.sentence);
  }
}
