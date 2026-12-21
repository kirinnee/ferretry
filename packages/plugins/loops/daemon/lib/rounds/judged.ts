/**
 * DID THE JUDGE PASS THIS TASK ON THIS COMMIT (D18: "the judge's pass on the current head still gates every merge"). One read over
 * the round runner's own rows, answered `true` only when all of it still stands: the run ended `passed`, its last round is about
 * exactly that head, and the spec it was judged under is the task's approved spec NOW. A run that was restarted, a head that moved
 * or a spec that was re-written is `false`. A Board that cannot be read rejects: the caller reads that as no pass.
 */
import type { RoundBoard } from './ports.ts';
import type { RunStore } from './run-store.ts';
import type { RoundStore } from '../round-store.ts';

export interface JudgedDeps {
  readonly runs: Pick<RunStore, 'get'>;
  readonly rounds: Pick<RoundStore, 'roundsOf'>;
  readonly board: Pick<RoundBoard, 'facts'>;
}

export const judgePassedOn =
  (deps: JudgedDeps) =>
  async (task: string, head: string): Promise<boolean> => {
    const run = await deps.runs.get(task);
    if (run?.state !== 'passed') return false;
    const last = (await deps.rounds.roundsOf(task, run.generation)).at(-1);
    if (last === undefined || last.missed || last.headSha !== head || last.specDigest === null) return false;
    const facts = await deps.board.facts(task);
    return facts?.specApproved === true && facts.specDigest === last.specDigest;
  };
