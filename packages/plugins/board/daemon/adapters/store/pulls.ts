import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { PullsFile } from '../../../contract/index.ts';

const EMPTY: PullsFile = { format: 1, waiting: [], seen: {}, heard: {}, owed: [], follows: [] };

/**
 * What the look at GitHub keeps between two looks (`state/board/pulls.json`): since when something is so, who follows what, and when this machine began to look. A damaged
 * file reads as an empty one and is said by the kernel: what is true is found again at the next look, and only who followed what is lost.
 */
export class PullsStore {
  constructor(
    private readonly state: StatePort,
    private readonly file: StateFileDef<string, PullsFile>,
  ) {}

  async read(): Promise<PullsFile> {
    const read = await this.state.read(this.file);
    return (read.ok ? read.value : undefined) ?? EMPTY;
  }

  /** Changes what is kept, one change at a time; `change` gives the same object back where nothing is to write. */
  async update(change: (kept: PullsFile) => PullsFile): Promise<PullsFile> {
    const now = await this.read();
    if (change(now) === now) return now;
    let written = now;
    await this.state.update(this.file, held => {
      written = change(held ?? EMPTY);
      return written;
    });
    return written;
  }
}
