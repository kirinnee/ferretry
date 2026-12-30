import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { PullNoticesFile } from '../../../contract/index.ts';
import type { BoardDiagnostics } from '../../lib/board/index.ts';
import { NO_NOTICES } from '../../lib/notices/model.ts';

/** The first number after a file that cannot be read: far from the numbers ferrets still have in their chats. */
const AFTER_DAMAGE = 100_000;
const NUMBERS = 900_000;

/**
 * The notices (`state/board/pull-notices.json`), read once and then held: this daemon is the only one that writes them, one change at a time.
 *
 * A DAMAGED FILE is never written over, so they are then held in memory alone: whoever waits is still told, and what is true is found again at the next start. A
 * disk that did not answer is no damage: that one change fails, nothing of it counts, and the next beat tries again.
 */
export class PullNoticesStore {
  private held: PullNoticesFile | undefined;
  private isInMemory = false;

  constructor(
    private readonly state: StatePort,
    private readonly file: StateFileDef<string, PullNoticesFile>,
    private readonly nowMs: () => number,
    private readonly diagnostics: BoardDiagnostics,
  ) {}

  async read(): Promise<PullNoticesFile> {
    this.held ??= await this.first();
    return this.held;
  }

  async keep(file: PullNoticesFile): Promise<void> {
    await this.read();
    if (!this.isInMemory) await this.write(() => file);
    this.held = file;
  }

  private async first(): Promise<PullNoticesFile> {
    const read = await this.state.read(this.file);
    if (read.ok && read.value !== undefined) return read.value;
    // The kernel answers a file it can not use as an absent one, so whether there is one is asked.
    if ((await this.state.version(this.file)) === undefined) return NO_NOTICES;
    const kept = await this.write(held => held ?? NO_NOTICES);
    return kept ?? { ...NO_NOTICES, next: AFTER_DAMAGE + (Math.floor(this.nowMs() / 60_000) % NUMBERS) };
  }

  /** What stands in the file now; `undefined`: it is damaged, and from here on they are in memory alone. */
  private async write(
    change: (held: PullNoticesFile | undefined) => PullNoticesFile,
  ): Promise<PullNoticesFile | undefined> {
    const written = await this.state.update(this.file, change);
    if (written.ok) return written.value;
    const { reason, sentence } = written.error;
    if (reason === 'io') throw new Error(sentence);
    this.isInMemory = true;
    this.diagnostics.warn(`the notices about pull requests are held in memory alone: ${sentence}`);
    return undefined;
  }
}
