/**
 * WHICH ROUND RUNS ENDED A SHORT TIME AGO, read from the rows that exist (nothing is stored for it). `round_runs` holds ONE row per
 * task, so a new run of the task wipes the end of the one before: the end of an older generation is read from its last round's close,
 * which the run's own end writes in the same transaction (`Ledger.decide`). When that round had closed a moment before the end, the time
 * is a little early: a ferret its lead resumed in between is then spared, never one stopped that should stay.
 */
import type { WorkerDb } from '@ferretry/kernel/worker-db';
import { unwrap } from '../store.ts';

export interface EndedRun {
  readonly task: string;
  readonly generation: number;
  readonly endedAt: number;
  /** The lead, for the newest generation; an older one names its lead on its roles. */
  readonly lead: string | null;
}

export interface RunRole {
  readonly ferret: string;
  readonly lead: string;
}

/** The most ended runs one look reads (the newest first) and the most roles of one run. */
const MAX_ENDED = 200;
const MAX_ROLES = 500;

export class EndedRuns {
  constructor(private readonly db: WorkerDb) {}

  async since(from: number): Promise<readonly EndedRun[]> {
    return unwrap(
      await this.db.page<EndedRun>(
        `SELECT task, generation, ended_at AS endedAt, lead FROM round_runs WHERE state != 'active' AND ended_at >= ?
           UNION ALL
         SELECT r.task AS task, r.generation AS generation, MAX(r.ended_at) AS endedAt, NULL AS lead
           FROM rounds r JOIN round_runs p ON p.task = r.task
           WHERE r.ended_at >= ? AND r.generation < p.generation GROUP BY r.task, r.generation
         ORDER BY endedAt DESC LIMIT ?`,
        [from, from, MAX_ENDED],
      ),
    );
  }

  /** The role ferrets of ONE run, of all its rounds. */
  async roles(run: { readonly task: string; readonly generation: number }): Promise<readonly RunRole[]> {
    return unwrap(
      await this.db.page<RunRole>(
        'SELECT DISTINCT ferret, lead FROM round_roles WHERE task = ? AND generation = ? ORDER BY ferret LIMIT ?',
        [run.task, run.generation, MAX_ROLES],
      ),
    );
  }
}
