import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { PullsFile } from '../../../contract/index.ts';

const EMPTY: PullsFile = { format: 1, waiting: [], seen: {}, heard: {}, owed: [], follows: [] };
const A_DAY_MS = 24 * 60 * 60_000;

/**
 * What the look at GitHub keeps between two looks (`state/board/pulls.json`): since when something is so, who follows what, and when this machine began to look.
 *
 * A DAMAGED FILE is said by the kernel and never written over. This run then goes on from memory, and counts as looking since a day ago: what is true is told once
 * more rather than not at all, and only who followed what is lost.
 */
export class PullsStore {
  private memory: PullsFile | undefined;

  constructor(
    private readonly state: StatePort,
    private readonly file: StateFileDef<string, PullsFile>,
    private readonly nowMs: () => number,
  ) {}

  async read(): Promise<PullsFile> {
    if (this.memory !== undefined) return this.memory;
    const read = await this.state.read(this.file);
    if (read.ok) return read.value ?? EMPTY;
    this.memory = { ...EMPTY, began: new Date(this.nowMs() - A_DAY_MS).toISOString() };
    return this.memory;
  }

  /** Changes what is kept; `change` gives the same object back where nothing is to write. */
  async update(change: (kept: PullsFile) => PullsFile): Promise<PullsFile> {
    const now = await this.read();
    if (this.memory !== undefined) {
      this.memory = change(this.memory);
      return this.memory;
    }
    if (change(now) === now) return now;
    let written = now;
    await this.state.update(this.file, held => {
      written = change(held ?? EMPTY);
      return written;
    });
    return written;
  }
}
