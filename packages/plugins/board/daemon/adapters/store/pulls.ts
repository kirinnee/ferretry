import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { PullsFile } from '../../../contract/index.ts';

const EMPTY: PullsFile = { format: 1, waiting: [], past: [], seen: {}, heard: {}, owed: [], follows: [] };
const A_DAY_MS = 24 * 60 * 60_000;

/**
 * What the look at GitHub keeps between two looks (`state/board/pulls.json`): since when something is so, who follows what, and when this machine began to look.
 *
 * A DAMAGED FILE is said by the kernel and never written over. This run then goes on from memory, and counts as looking since a day ago: what is true is told once
 * more rather than not at all, and only who followed what is lost. A disk that did not answer is no damage: that one look ends, and the next one reads again.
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
    if (read.ok && read.value !== undefined) return read.value;
    // The kernel answers a file it can not use as an absent one, so whether there is one is asked.
    return (await this.state.version(this.file)) === undefined ? EMPTY : await this.write(kept => kept);
  }

  /** Changes what is kept; `change` gives the same object back where nothing is to write. */
  async update(change: (kept: PullsFile) => PullsFile): Promise<PullsFile> {
    const now = await this.read();
    if (this.memory === undefined) return change(now) === now ? now : await this.write(change);
    this.memory = change(this.memory);
    return this.memory;
  }

  private async write(change: (kept: PullsFile) => PullsFile): Promise<PullsFile> {
    const written = await this.state.update(this.file, held => change(held ?? EMPTY));
    if (written.ok) return written.value;
    if (written.error.reason === 'io') throw new Error(written.error.sentence);
    this.memory = change({ ...EMPTY, began: new Date(this.nowMs() - A_DAY_MS).toISOString() });
    return this.memory;
  }
}
