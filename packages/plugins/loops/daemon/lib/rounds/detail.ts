/** The task's review picture projects recorded decisions and the runner's read-only gates. Pure. */
import {
  RoundDetailSchema,
  smallNotesOf,
  type Finding,
  type RoundDetail,
  type RoundRunRow,
  type VerdictAt,
  type WatchRow,
} from '../../../contract/index.ts';
import type { RoundRecord } from '../round-store.ts';
import type { NeedsLedger } from './assess.ts';
import { tripAsk } from './breaker.ts';
import type { DesignDecision } from './design-store.ts';
import type { PendingEntry } from './ledger.ts';
import { currentVerdicts } from './snapshot.ts';
import { pendingName, verifySlot, type VerifyQueue } from './verify.ts';

export interface DetailFacts {
  readonly task: string;
  readonly run: RoundRunRow | undefined;
  readonly round: RoundRecord | undefined;
  readonly total: number;
  readonly ledger: NeedsLedger & { readonly missed: number; readonly rulings: number };
  readonly verdicts: readonly VerdictAt[];
  readonly judgement: string | null;
  readonly head: string | null;
  readonly queue: VerifyQueue;
  readonly decision: PendingEntry | undefined;
  readonly watch: WatchRow | null;
  readonly askId: string | null;
  /** The judge's last "another round" of this run generation: its round, the head it judged and its reasons. */
  readonly recorded?: { readonly round: number; readonly head: string; readonly reasons: readonly string[] };
  /** The run's design review once it answered (step back after round 3). */
  readonly stepBack?: Pick<DesignDecision, 'round' | 'decision' | 'invariant' | 'why'>;
}

export const projectRoundDetail = (input: DetailFacts): RoundDetail => {
  const { run, round, ledger, decision } = input;
  const message = decision?.message;
  // A terminal run retains its recorded decision even if the work folder or spec has changed since.
  const judge =
    run === undefined
      ? null
      : run.state === 'completed'
        ? // built by another hand: nothing was judged, so there is no judge outcome to show
          null
        : run.state === 'passed'
          ? { outcome: 'pass' as const }
          : run.state === 'stopped'
            ? { outcome: 'stopped' as const, reason: run.reason ?? 'The run stopped.' }
            : run.state === 'tripped' && message?.type === 'trip'
              ? {
                  outcome: 'stop' as const,
                  reason: {
                    reason: message.reasons[0],
                    reasons: message.reasons,
                    message: message.text,
                    choices: message.choices,
                  },
                }
              : run.state === 'tripped'
                ? { outcome: 'tripped' as const, reason: run.reason ?? 'The recorded trip question is unavailable.' }
                : input.recorded !== undefined && run.state === 'active'
                  ? {
                      outcome: 'another-round' as const,
                      reasons: [...input.recorded.reasons],
                      round: input.recorded.round,
                      head: input.recorded.head,
                      waiting: input.judgement ?? 'waiting for the runner to record its judgement',
                    }
                  : {
                      outcome: 'waiting' as const,
                      reason: input.judgement ?? 'waiting for the runner to record its judgement',
                    };
  const board =
    decision?.built == null ? { moved: false } : (JSON.parse(decision.built) as { moved: boolean; reason?: string });
  const ask =
    run?.state === 'tripped' &&
    message?.type === 'trip' &&
    decision !== undefined &&
    board.moved &&
    message.stage === 'stalled'
      ? tripAsk({
          task: decision.task,
          generation: decision.generation,
          round: decision.round,
          outcome: { stage: message.stage, reasons: message.reasons, text: message.text },
          choices: message.choices,
          board,
        })
      : null;
  const current = ledger.rounds.at(-1);
  const verify = (current?.verify ?? []).filter(
    finding =>
      input.queue.toStart.some(next => next.id === finding.id) ||
      input.queue.pending.includes(pendingName(verifySlot(finding.id))),
  );
  // The small notes of the EARLIER rounds stay on the page: a second round does not make them disappear.
  const shown = new Set([...(current?.notes ?? []), ...(current?.needs ?? [])].map(finding => finding.issue));
  const earlierSmall = smallNotesOf(ledger.rounds.slice(0, -1)).filter(note => !shown.has(note.issue));
  const notes: readonly Finding[] = [
    ...earlierSmall,
    ...(current?.notes ?? []),
    ...(current?.verify ?? []).filter(finding => !verify.includes(finding)),
  ];
  const recorded = message?.type === 'pass' ? message.sha : round?.headSha;
  const headStatus =
    run === undefined
      ? null
      : `${run.state === 'active' ? 'Checkpoint' : 'Recorded history'}${recorded == null ? '' : ` on ${recorded.slice(0, 7)}`}; ${input.head === null ? 'the head of the work folder cannot be read' : `the work folder is now at ${input.head.slice(0, 7)}`}`;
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
    verdicts:
      round === undefined || input.head === null || input.head !== round.headSha
        ? []
        : currentVerdicts(round, input.verdicts),
    needs: [...ledger.open],
    verify,
    notes,
    rulings: ledger.rulings,
    judge,
    headStatus,
    breaker:
      ask === null
        ? null
        : {
            choices: [...ask.options],
            askKey: ask.key,
            askId: input.askId,
            hold: null,
          },
    stepBack:
      input.stepBack === undefined
        ? null
        : {
            afterRound: input.stepBack.round,
            decision: input.stepBack.decision,
            invariant: input.stepBack.invariant,
            why: input.stepBack.why,
          },
    watch: input.watch,
  });
};
