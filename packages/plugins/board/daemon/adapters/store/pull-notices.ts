import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { PullNoticesFile } from '../../../contract/index.ts';
import type { BoardDiagnostics } from '../../lib/board/index.ts';
import { NO_NOTICES } from '../../lib/notices/model.ts';

/** The first number after a file that cannot be read: far from the numbers ferrets still have in their chats. */
const AFTER_DAMAGE = 100_000;
const NUMBERS = 900_000;

/**
 * The notices (`state/board/pull-notices.json`), read once and then held: this daemon is the only one that writes them, one change at a time. A damaged file is
 * never written over, so they are then held in memory alone: whoever waits is still told, and what is true is found again at the next start.
 */
export class PullNoticesStore {
  private held: PullNoticesFile | undefined;
  private isUnkept = false;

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
    this.held = file;
    try {
      await this.state.write(this.file, file);
      this.isUnkept = false;
    } catch (error) {
      if (!this.isUnkept)
        this.diagnostics.warn(`the notices about pull requests are held in memory alone: ${String(error)}`);
      this.isUnkept = true;
    }
  }

  private async first(): Promise<PullNoticesFile> {
    const read = await this.state.read(this.file);
    if (read.ok && read.value !== undefined) return read.value;
    const isThere = (await this.state.version(this.file)) !== undefined;
    return isThere ? { ...NO_NOTICES, next: AFTER_DAMAGE + (Math.floor(this.nowMs() / 60_000) % NUMBERS) } : NO_NOTICES;
  }
}
