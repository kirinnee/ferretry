/** The task's review picture, projected from the same ledger and judgement the runner consumes. Pure. */
import {
  OWNER_CHOICES,
  RoundDetailSchema,
  evaluateBreaker,
  type RoundDetail,
  type RoundRunRow,
  type VerdictAt,
  type WatchRow,
} from '../../../contract/index.ts';
import type { RoundRecord } from '../round-store.ts';
import { judgeRound, type JudgementInput, type NeedsLedger } from './assess.ts';
import { tripAsk, tripOutcome } from './breaker.ts';
import { currentVerdicts } from './snapshot.ts';

export interface DetailFacts {
  readonly task: string;
  readonly run: RoundRunRow | undefined;
  readonly round: RoundRecord | undefined;
  readonly total: number;
  readonly ledger: NeedsLedger & { readonly missed: number; readonly rulings: number };
  readonly verdicts: readonly VerdictAt[];
  readonly judgement:
    | Omit<JudgementInput, 'ledger' | 'verdicts' | 'missedRounds' | 'deadlineMs' | 'nowMs'>
    | string
    | null;
  readonly deadlineMs: number | undefined;
  readonly nowMs: number;
  readonly watch: WatchRow | null;
  readonly askId: string | null;
}

export const projectRoundDetail = (input: DetailFacts): RoundDetail => {
  const { run, round, ledger } = input;
  const verdicts = round === undefined ? [] : currentVerdicts(round, input.verdicts);
  const judgement =
    typeof input.judgement === 'object' && input.judgement !== null
      ? judgeRound({
          ...input.judgement,
          ledger,
          verdicts,
          missedRounds: ledger.missed,
          deadlineMs: input.deadlineMs,
          nowMs: input.nowMs,
        })
      : null;
  const trip =
    judgement?.trip ??
    evaluateBreaker({
      rounds: ledger.rounds.map(each => [...each.needs]),
      roundCap: 5,
      missedRounds: ledger.missed,
      ...(input.deadlineMs === undefined ? {} : { deadlineMs: input.deadlineMs }),
      nowMs: input.nowMs,
    });
  const ask =
    run?.state === 'tripped'
      ? tripAsk({
          task: input.task,
          generation: run.generation,
          round: round?.n ?? 0,
          outcome:
            trip === null
              ? { stage: 'stalled', reasons: [], text: run.reason ?? 'The run stopped.' }
              : tripOutcome(trip),
          choices: OWNER_CHOICES,
        })
      : null;
  const current = ledger.rounds.at(-1);
  return RoundDetailSchema.parse({
    task: input.task,
    run: run === undefined ? null : { state: run.state, reason: run.reason },
    round:
      round === undefined
        ? null
        : {
            n: round.n,
            state: round.state,
            headSha: round.headSha,
            visit: round.visit,
            missed: round.missed,
            total: input.total,
          },
    verdicts,
    needs: [...ledger.open],
    verify: [...(current?.verify ?? [])],
    notes: [...(current?.notes ?? [])],
    rulings: ledger.rulings,
    judge:
      typeof input.judgement === 'string'
        ? { outcome: 'waiting', reason: input.judgement }
        : (judgement?.outcome ?? null),
    breaker: ask === null ? null : { choices: [...ask.options], askKey: ask.key, askId: input.askId },
    watch: input.watch,
  });
};
