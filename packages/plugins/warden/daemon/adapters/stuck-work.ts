import type { StatePort } from '@ferretry/kernel/contract';
import { WARDEN_STUCK_WORK } from '../../contract/stuck-work.ts';
import type { StuckMemory } from '../lib/stuck-work.ts';

/** `state/warden/stuck-work.json` over the kernel's state folder: what the way up has seen and done, written before it tells anybody. */
export class StateStuckWork {
  constructor(private readonly state: StatePort) {}

  /** The memory as last written; `undefined` when there is none yet or the file is damaged (counting starts again). */
  async read(): Promise<StuckMemory | undefined> {
    const read = await this.state.read(WARDEN_STUCK_WORK);
    if (!read.ok || read.value === undefined) return undefined;
    return { firstLook: read.value.firstLook, things: read.value.things };
  }

  async write(memory: StuckMemory): Promise<void> {
    const written = await this.state.update(WARDEN_STUCK_WORK, () => ({
      format: 1 as const,
      firstLook: memory.firstLook,
      things: memory.things,
    }));
    if (!written.ok) throw new Error(written.error.sentence);
  }
}
