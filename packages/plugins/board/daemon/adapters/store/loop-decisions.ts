import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { TaskId } from '../../../contract/index.ts';
import type { LoopDecision, LoopsFile } from '../../../contract/loops-file.ts';
import type { LoopDecisions } from '../../lib/work/loop-decisions.ts';

const EMPTY: LoopsFile = { format: 1, tasks: {} };

/** What one read of the file answers for any task. */
export type LoopDecisionRead = (task: TaskId) => LoopDecision | undefined;

/**
 * `state/board/loops.json` (see {@link LoopsFile}). A file that cannot be read answers `unreadable`: the caller asks for a review as before,
 * never "no loop" from a damaged file. `asked` is true while Loops is live.
 */
export class KernelLoopDecisions implements LoopDecisions {
  constructor(
    private readonly state: StatePort,
    private readonly file: StateFileDef<string, LoopsFile>,
    private readonly loopsOn: () => boolean,
    private readonly diagnostics: { readonly warn: (message: string) => void },
  ) {}

  asked(): boolean {
    return this.loopsOn();
  }

  async of(task: TaskId): Promise<LoopDecision | 'unreadable' | undefined> {
    // Loops off: an answer from before stays in the file and says nothing, on no item and in no line.
    return this.loopsOn() ? await this.kept(task) : undefined;
  }

  async kept(task: TaskId): Promise<LoopDecision | 'unreadable' | undefined> {
    const read = await this.snapshot();
    return read === 'unreadable' ? 'unreadable' : read(task);
  }

  async withoutLoop(task: TaskId): Promise<boolean> {
    if (!this.loopsOn()) return true;
    const decision = await this.of(task);
    return decision !== 'unreadable' && decision?.loop === 'no';
  }

  /** The file read ONCE, asked as many times as needed. `unreadable` is said once, here. */
  async snapshot(): Promise<LoopDecisionRead | 'unreadable'> {
    const read = await this.state.read(this.file);
    if (!read.ok) {
      this.diagnostics.warn('the board loop decisions cannot be read; a review is asked for as before');
      return 'unreadable';
    }
    const rows = read.value?.tasks ?? {};
    return task => rows[task];
  }

  async decide(task: TaskId, decision: LoopDecision): Promise<void> {
    const updated = await this.state.update(this.file, (held = EMPTY) => ({
      format: 1 as const,
      tasks: { ...held.tasks, [task]: decision },
    }));
    if (!updated.ok) {
      this.diagnostics.warn(`the board loop decision of ${task} cannot be written`);
      throw new Error('the board loop decisions cannot be written');
    }
  }
}
