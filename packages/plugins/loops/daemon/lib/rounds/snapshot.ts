/** Read-only inputs shared by the runner and its task detail. Every long list is drained to its end. */
import type { ClassifyRules, MakeSpecChecks, RoundRunRow, VerdictAt } from '../../../contract/index.ts';
import type { RoleRecord, RoundRecord, RoundStore } from '../round-store.ts';
import { gatherChecks, needsLedger, performanceOf, type RoundFindings } from './assess.ts';
import { type Checkpoint, CheckpointSchema, localChecks } from './checkpoint.ts';
import type { RoundCi, TaskFacts } from './ports.ts';

/** A READY on an earlier visit of the same SHA is void. No readable checkpoint means no current verdict. */
export const currentVerdicts = (
  round: Pick<RoundRecord, 'checkpoint' | 'headSha'>,
  verdicts: readonly VerdictAt[],
): readonly VerdictAt[] => {
  const parsed = CheckpointSchema.safeParse(round.checkpoint);
  return parsed.success
    ? verdicts.filter(verdict => verdict.sha === round.headSha && verdict.visit === parsed.data.visit)
    : [];
};

/** The reviewer each seat has now: the last started in it. */
export const currentReviewers = (roles: readonly RoleRecord[]): readonly string[] => {
  const seats = new Map<string, string>();
  for (const role of roles) if (role.role === 'reviewer') seats.set(role.slot ?? '', role.ferret);
  return [...seats.values()];
};

export const readRoundLedger = async (
  store: Pick<RoundStore, 'roundsOf' | 'findings' | 'rulings' | 'closedNeeds'>,
  run: Pick<RoundRunRow, 'task' | 'generation'>,
  facts: TaskFacts | undefined,
  rules: ClassifyRules,
) => {
  const rounds: RoundFindings[] = [];
  for (const round of await store.roundsOf(run.task, run.generation))
    rounds.push({
      n: round.n,
      // These store methods drain their byte-bounded keyset pages, including BOTH findings and rulings, with no hard cap.
      findings: round.headSha === null ? [] : await store.findings(run.task, round.n),
      missed: round.missed,
    });
  const performance = facts === undefined ? undefined : performanceOf(facts);
  const rulings = await store.rulings(run.task);
  return {
    ...needsLedger({
      rounds,
      rulings,
      rankedParams: performance?.ok ? performance.value?.ranked : undefined,
      rules,
      closed: await store.closedNeeds(run.task),
    }),
    missed: rounds.filter(round => round.missed).length,
    rulings: rulings.length,
  };
};

/** Same CI and command snapshot as the runner; unknown is a wait, never green. */
export const readRoundChecks = async (
  ci: RoundCi,
  run: RoundRunRow,
  spec: MakeSpecChecks,
  head: string,
  checkpoint: Checkpoint,
) => {
  const { repo, branch } = run.config;
  const local = localChecks(checkpoint);
  if (repo === undefined) return gatherChecks({ spec, head, local, protection: undefined, ci: undefined });
  const protection = branch === undefined ? undefined : await ci.required(run.project, repo, branch);
  return gatherChecks({ spec, head, local, protection, ci: await ci.checksOn(run.project, repo, head) });
};
