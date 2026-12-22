import type { StatePort } from '@ferretry/kernel/contract';
import { ScratchFile, type ScratchDocument } from '../../../contract/state.ts';
import type { ScratchRegistry } from '../../lib/scratch/ports.ts';
import { WorktreeError } from '../../lib/worktrees/errors.ts';

const EMPTY: ScratchDocument = { seen: [], trash: [] };
const damaged = (): WorktreeError =>
  new WorktreeError('registry_damaged', 'the scratch registry is damaged and cannot be read');

/** `state/ferrets/scratch.json` through the state port's chain, as the worktree registry. A missing file is empty; one that will not parse is damage. */
export class StateScratchRegistry implements ScratchRegistry {
  constructor(private readonly state: StatePort) {}

  async read(): Promise<ScratchDocument> {
    const read = await this.state.read(ScratchFile);
    if (!read.ok) throw damaged();
    return read.value ?? EMPTY;
  }

  async write(mutate: (current: ScratchDocument) => ScratchDocument): Promise<void> {
    const written = await this.state.update(ScratchFile, current => mutate(current ?? EMPTY));
    if (!written.ok) throw damaged();
  }
}
