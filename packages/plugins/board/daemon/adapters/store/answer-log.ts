import type { StatePort, StateFileDef } from '@ferretry/kernel/contract';
import type { AnswersFile } from '../../../contract/index.ts';

/** The board's place in Asks' answers feed, and the gate entries it has seen answered. */
const EMPTY_ANSWERS: AnswersFile = { format: 1, cursor: null, answered: {}, retrying: null };

/**
 * `state/board/answers.json`. Damage reads as a fresh start: the whole feed is read again, and each answer is applied once
 * by its id (a replay finds the task already past that gate), so a lost file costs a re-read, never a second move.
 */
export class KernelAnswerLog {
  constructor(
    private readonly state: StatePort,
    private readonly file: StateFileDef<string, AnswersFile>,
    private readonly diagnostics: { readonly warn: (message: string) => void },
  ) {}

  async read(): Promise<AnswersFile> {
    const read = await this.state.read(this.file);
    if (!read.ok) {
      this.diagnostics.warn('the board answers cursor is damaged; reading the answers again');
      return EMPTY_ANSWERS;
    }
    return read.value ?? EMPTY_ANSWERS;
  }

  async write(value: AnswersFile): Promise<void> {
    await this.state.write(this.file, value);
  }
}
