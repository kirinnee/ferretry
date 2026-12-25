/**
 * DID THE JUDGE PASS THIS TASK ON THIS COMMIT (D18: "the judge's pass on the current head still gates every merge"). One read over
 * the round runner's own rows, answered `true` only when all of it still stands: the run ended `passed` (a state only the judge
 * writes), the pass the judge RECORDED in the transaction that ended the round is for exactly this run generation, this head and the
 * spec it was judged under, and that spec is the task's approved spec NOW. A run that was restarted, a head that moved, a spec that
 * was re-written, a run the Board's own Built completed from outside (`completed`) or a pass nobody recorded is `false`. A loop
 * passes a commit before it is pushed, so GitHub's checks are asked here (`github-green.ts`); an older run waited for them itself. A
 * Board that cannot be read rejects: the caller reads that as no pass.
 */
import { type LoopsApi, readMakeSpec } from '../../../contract/index.ts';
import { greenOnGitHub } from './github-green.ts';
import type { RoundBoard, RoundCi } from './ports.ts';
import type { RunStore } from './run-store.ts';
import type { RoundStore } from '../round-store.ts';
import type { Ledger } from './ledger.ts';

export interface JudgedDeps {
  readonly runs: Pick<RunStore, 'get'>;
  readonly rounds: Pick<RoundStore, 'roundsOf'>;
  readonly board: Pick<RoundBoard, 'facts'>;
  /** The decision the run's ending recorded: the judge's pass names the head and the spec digest it passed. */
  readonly ledger: Pick<Ledger, 'decisionOf'>;
  readonly ci: RoundCi;
}

export const judgePassedOn =
  (deps: JudgedDeps): NonNullable<LoopsApi['judgePassed']> =>
  async (task, head, pull) => {
    const run = await deps.runs.get(task);
    if (run?.state !== 'passed') return false;
    const last = (await deps.rounds.roundsOf(task, run.generation)).at(-1);
    if (last === undefined || last.missed || last.headSha !== head || last.specDigest === null) return false;
    // The judge's own record, written in the transaction that ended the round: not the Board's stage, not the run's state alone.
    const recorded = (await deps.ledger.decisionOf(task, run.generation))?.message;
    if (recorded?.type !== 'pass' || recorded.sha !== head || recorded.spec !== last.specDigest) return false;
    const facts = await deps.board.facts(task);
    if (facts?.specApproved !== true || facts.specDigest !== last.specDigest) return false;
    if (run.config.loop !== 'rebuild') return true;
    const spec = readMakeSpec(facts.specMarkdown ?? '');
    if (!spec.ok) return false;
    const named = spec.value.checks.flatMap(check => (check.kind === 'check' ? [check.name] : []));
    return await greenOnGitHub(deps.ci, { project: run.project, head, pull, named });
  };
