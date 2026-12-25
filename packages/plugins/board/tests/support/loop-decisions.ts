import type { TaskId } from '../../contract/index.ts';
import type { LoopDecision } from '../../contract/loops-file.ts';
import type { LoopDecisions } from '../../daemon/lib/work/loop-decisions.ts';

/** The loop decisions in memory. `mode`: Loops live (`on`, so a make task's triage must carry the answer), Loops off (`off`), or the file cannot be read. */
export class MemoryLoopDecisions implements LoopDecisions {
  readonly rows = new Map<string, LoopDecision>();
  constructor(public mode: 'on' | 'off' | 'unreadable' = 'on') {}

  asked(): boolean {
    return this.mode !== 'off';
  }

  async of(task: TaskId): Promise<LoopDecision | 'unreadable' | undefined> {
    return this.mode === 'off' ? undefined : await this.kept(task);
  }

  async kept(task: TaskId): Promise<LoopDecision | 'unreadable' | undefined> {
    return this.mode === 'unreadable' ? 'unreadable' : this.rows.get(task);
  }

  async withoutLoop(task: TaskId): Promise<boolean> {
    if (this.mode === 'off') return true;
    return this.mode !== 'unreadable' && this.rows.get(task)?.loop === 'no';
  }

  async decide(task: TaskId, decision: LoopDecision): Promise<void> {
    this.rows.set(task, decision);
  }
}
