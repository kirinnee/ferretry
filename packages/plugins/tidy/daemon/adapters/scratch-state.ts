import type { StatePort } from '@ferretry/kernel/contract';
import { HousekeepingFile, type Housekeeping } from '../../contract/index.ts';
import type { ScratchTrashState } from '../lib/scratch-trash.ts';

/** Absence is a new store; an invalid format or unreadable journal never becomes an empty one. */
export const initialScratchState = (): Housekeeping => ({
  format: 2,
  trash: [],
  reclaimedBytes: 0,
  reclaimedFerrets: 0,
});

export class StateScratchTrash implements ScratchTrashState {
  constructor(private readonly state: StatePort) {}
  async read(): Promise<Housekeeping> {
    const found = await this.state.read(HousekeepingFile);
    if (!found.ok) throw new Error('scratch housekeeping is unreadable');
    return found.value ?? initialScratchState();
  }
  async update(edit: (state: Housekeeping) => Housekeeping): Promise<void> {
    const saved = await this.state.update(HousekeepingFile, current => edit(current ?? initialScratchState()));
    if (!saved.ok) throw new Error('scratch housekeeping could not be recorded');
  }
}
