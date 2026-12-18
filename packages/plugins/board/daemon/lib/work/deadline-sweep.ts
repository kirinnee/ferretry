/** Deadline failures commit independently, before the job starts any capacity-planning reads. */
import { InstantSchema } from '@ferretry/std';
import { CardSchema, type Task, type TaskId } from '../../../contract/index.ts';
import type { BoardDiagnostics, BoardWrite } from '../board/index.ts';
import { deadlineLapsed, failWrite } from './deadline.ts';
import { isWorkTask } from './to-scheduler.ts';

export interface DeadlineSweepPorts {
  /** One open-board read; no roster, lane, ask, holding or spend read. */
  readonly candidates: () => Promise<readonly Task[]>;
  /** The store re-reads this row under its write lock and commits against that row's version. */
  readonly write: (id: TaskId, decide: (current: Task | undefined) => Promise<BoardWrite<boolean>>) => Promise<unknown>;
  readonly now: () => string;
  readonly changed: (tasks: readonly Task[]) => void;
  readonly diagnostics: BoardDiagnostics;
}

export interface DeadlineSweepReport {
  readonly failed: readonly TaskId[];
  readonly refused: readonly { readonly task: TaskId; readonly why: string }[];
  readonly problem?: string;
}

const wordsOf = (error: unknown): string => String(error instanceof Error ? error.message : error);

export class DeadlineSweep {
  constructor(private readonly ports: DeadlineSweepPorts) {}

  async tick(): Promise<DeadlineSweepReport> {
    let rows: readonly Task[];
    try {
      rows = await this.ports.candidates();
    } catch (error) {
      const problem = `the deadlines could not be read: ${wordsOf(error)}`;
      this.ports.diagnostics.warn(problem);
      return { failed: [], refused: [], problem };
    }
    const now = InstantSchema.parse(this.ports.now());
    const failed: TaskId[] = [];
    const refused: { task: TaskId; why: string }[] = [];
    for (const row of rows
      .filter(isWorkTask)
      .filter(task => deadlineLapsed(task, now))
      .sort((a, b) => a.id.localeCompare(b.id))) {
      try {
        let changed: Task | undefined;
        await this.ports.write(row.id, async current => {
          if (current === undefined || !isWorkTask(current)) return { task: null, result: false };
          const next = failWrite(current, InstantSchema.parse(this.ports.now()));
          if (next === null) return { task: null, result: false };
          changed = CardSchema.parse(next);
          return { task: changed, result: true };
        });
        if (changed !== undefined) {
          failed.push(row.id);
          this.ports.changed([changed]);
        }
      } catch (error) {
        const why = `it could not be written: ${wordsOf(error)}`;
        refused.push({ task: row.id, why });
        this.ports.diagnostics.warn(`the deadline sweep could not write &${row.id}: ${wordsOf(error)}`);
      }
    }
    return { failed, refused };
  }
}
