/** What the messages and the task's page read of a run's rounds. Every long list is drained to its end. */
import type { RoundRunRow, VerdictAt } from '../../../contract/index.ts';
import type { RoundRecord, RoundStore } from '../round-store.ts';
import { needsLedger, performanceOf, type RoundFindings } from './assess.ts';
import { CheckpointSchema } from './checkpoint.ts';
import type { TaskFacts } from './ports.ts';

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

export const readRoundLedger = async (
  store: Pick<RoundStore, 'roundsOf' | 'findings' | 'rulings' | 'closedNeeds'>,
  run: Pick<RoundRunRow, 'task' | 'generation'>,
  facts: TaskFacts | undefined,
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
      closed: await store.closedNeeds(run.task),
    }),
    missed: rounds.filter(round => round.missed).length,
    rulings: rulings.length,
  };
};

