/** Deadline failures commit independently, before the job starts any capacity-planning reads. */
import { InstantSchema } from '@ferretry/std';
import { CardSchema, type Task, type TaskId } from '../../../contract/index.ts';
import type { BoardDiagnostics } from '../board/index.ts';
import { type Effects, liveEffects } from './effects.ts';
import { deadlineLapsed, failWrite } from './deadline.ts';
import { isWorkTask, type WorkTask } from './to-scheduler.ts';

export interface DeadlineSweepPorts {
  /** One open-board read; no roster, lane, ask, holding or spend read. */
  readonly candidates: () => Promise<readonly Task[]>;
  /** The store re-reads this row under its write lock and commits against that row's version. */
  readonly write: Effects['write'];
  readonly now: () => string;
  /**
   * The digest of the work config a stop is committed against, while a dispatcher is wired AND acts on this task: dispatch is on, or it starts
   * rounds and this is a make task. `undefined` otherwise (then a fail commits no stop: nothing acts on it, as before dispatch existed).
   */
  readonly stopConfig?: (task: WorkTask) => string | undefined;
  readonly changed: Effects['changed'];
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

  /** The rows that have lapsed (through `effects`: a preview sees what it has recorded), or why the deadlines could not be read. Reads once and writes nothing. */
  private async lapsed(
    effects: Effects,
  ): Promise<{ readonly rows: readonly WorkTask[] } | { readonly problem: string }> {
    let rows: readonly Task[];
    try {
      rows = effects.seen(await this.ports.candidates());
    } catch (error) {
      const problem = `the deadlines could not be read: ${wordsOf(error)}`;
      this.ports.diagnostics.warn(problem);
      return { problem };
    }
    const now = InstantSchema.parse(this.ports.now());
    return {
      rows: rows
        .filter(isWorkTask)
        .filter(task => deadlineLapsed(task, now))
        .sort((a, b) => a.id.localeCompare(b.id)),
    };
  }

  get live(): Effects {
    return liveEffects(this.ports);
  }

  async tick(): Promise<DeadlineSweepReport> {
    return await this.run(this.live);
  }

  /** One sweep whose fails go through `effects` (a tick's own, or a preview's recording). */
  async run(effects: Effects): Promise<DeadlineSweepReport> {
    const read = await this.lapsed(effects);
    if ('problem' in read) return { failed: [], refused: [], problem: read.problem };
    const failed: TaskId[] = [];
    const refused: { task: TaskId; why: string }[] = [];
    for (const row of read.rows) {
      let changed: Task | undefined;
      try {
        await effects.write(row.id, async current => {
          if (current === undefined || !isWorkTask(current)) return { task: null, result: false };
          const config = this.ports.stopConfig?.(current);
          const next = failWrite(
            current,
            InstantSchema.parse(this.ports.now()),
            config === undefined ? undefined : { config },
          );
          if (next === null) return { task: null, result: false };
          changed = CardSchema.parse(next);
          return { task: changed, result: true };
        });
      } catch (error) {
        const why = `it could not be written: ${wordsOf(error)}`;
        refused.push({ task: row.id, why });
        this.ports.diagnostics.warn(`the deadline sweep could not write &${row.id}: ${wordsOf(error)}`);
        continue;
      }
      if (changed === undefined) continue;
      // The fail is COMMITTED: it is reported as failed whatever the wake-up does, and only the wake-up's own error is logged.
      failed.push(row.id);
      try {
        effects.changed([changed]);
      } catch (error) {
        this.ports.diagnostics.warn(
          `the deadline sweep failed &${row.id} but could not tell the board's readers: ${wordsOf(error)}`,
        );
      }
    }
    return { failed, refused };
  }
}
