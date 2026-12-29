import type { SessionState } from '../../protocol/session.ts';
import type { ObservedRuntime, ObservedRuntimePolicy } from '../peers/harness-observation.ts';
import type {
  AnswerOperationRecord,
  AskedQuestion,
  QuestionDocument,
  QuestionPolicy,
  StructuredQuestionProjection,
} from '../peers/question.ts';
import { DEFAULT_TRANSCRIPT_TAIL, type TranscriptEvent } from '../peers/transcript.ts';

/**
 * What the question part folds through that Ferrets does not own: the conversation plugin's question projection
 * and answer reconciliation, and the harness plugins' observed-runtime projection — handed in by the host.
 */
export type QuestionStepPolicy = QuestionPolicy & ObservedRuntimePolicy;

/** How much of a transcript's end the question part reads: any in-flight question sits inside it. */
export const QUESTION_TAIL_EVENTS = DEFAULT_TRANSCRIPT_TAIL;

/** What one question look found: the session's document, its transcript tail and its answer receipts. */
export interface QuestionLook {
  /** The document's question and observed-runtime fields — the whole document on the main thread, the
   *  pushed facts on a session worker. */
  readonly state: QuestionDocument &
    Pick<
      SessionState,
      | 'observedModel'
      | 'observedModelAt'
      | 'observedModelEvidenceAt'
      | 'observedReasoningEffort'
      | 'observedEffortAt'
      | 'observedFast'
      | 'contextTokens'
      | 'contextAt'
      | 'contextWindow'
    >;
  readonly events: readonly TranscriptEvent[];
  /** The answer ledger, by request id. */
  readonly answers: ReadonlyMap<string, AnswerOperationRecord>;
  /** The question Claude's hook recorded as asked, which its transcript holds back while the form is open. */
  readonly asked?: AskedQuestion | undefined;
}

/**
 * The question part's patch: everything the writer needs to re-decide the state change UNDER the
 * session's lock, plus the receipts reconciliation settled.
 *
 * It carries the projections rather than a finished state patch on purpose. A lifecycle stop can commit
 * after the look but before the write; applying a patch computed from the look would resurrect its
 * `kill_failed` as `awaiting_question`. So the writer recomputes from these against the document it
 * holds the lock on — see {@link questionDocumentPatch}.
 */
export interface QuestionPatch {
  readonly kind: 'question';
  readonly projection: StructuredQuestionProjection;
  /** The answer receipts after reconciliation, which the state patch is decided against. */
  readonly records: readonly AnswerOperationRecord[];
  /** Receipts reconciliation promoted: appended to the ledger before the state is written — those of them
   *  that still stand when it is ({@link questionReceipts}). */
  readonly settlements: readonly AnswerOperationRecord[];
  readonly runtime: ObservedRuntime;
  /** Whether the look implied any state change at all; when not, the document is not rewritten. */
  readonly writes: boolean;
}

/**
 * The question and observed-runtime patch one look implies, or `undefined` when it implies nothing —
 * no receipt to settle and no field to change.
 *
 * TWO PROJECTIONS OVER ONE TAIL, not two reads. The open structured question and the harness's own
 * account of which model it is running are both recovered from the same events, and both are additive
 * over whatever the document already holds, so neither can erase the other's fields.
 */
export function stepQuestion(look: QuestionLook, policy: QuestionStepPolicy): QuestionPatch | undefined {
  const projection = policy.projectStructuredQuestion(policy.withAskedQuestion(look.events, look.asked));
  const answerEvidence = policy.reconcileAnswerEvidence(look.answers, look.state, {
    ...(projection.kind === 'pending' ? { activeToolUseId: projection.question.toolUseId } : {}),
    ...(projection.kind === 'resolved' ? { resolvedToolUseId: projection.toolUseId } : {}),
  });
  const records = [...answerEvidence.records.values()];
  const context = policy.projectObservedContext(look.events);
  const runtime: ObservedRuntime = {
    ...policy.projectObservedRuntime(look.events),
    ...(context === undefined ? {} : { context }),
  };
  // The model the harness SAID it was using, never the one the session was launched with. Nothing else
  // in the daemon writes these fields, so every surface that shows a running model is reading this.
  const writes =
    Object.keys({
      ...policy.structuredQuestionStatePatch(look.state, projection, records),
      ...policy.observedRuntimeStatePatch(look.state, runtime),
    }).length > 0;
  if (!writes && answerEvidence.settlements.length === 0) return undefined;
  return { kind: 'question', projection, records, settlements: answerEvidence.settlements, runtime, writes };
}

/** A question patch's receipts as they stand against the ledger the writer reads under the answer key. */
export interface QuestionReceipts {
  /** The settlements still owed: each one's receipt is still the very `accepted` row the look settled. */
  readonly settlements: readonly AnswerOperationRecord[];
  /** The ledger once those are appended: what the document patch is then decided against. */
  readonly records: readonly AnswerOperationRecord[];
}

/**
 * The look's settlements that still stand against the ledger AS IT IS NOW, and the receipts the document
 * patch is decided against.
 *
 * A SETTLEMENT IS A COMPARE-AND-SET on the receipt it settles. A look decides from the receipts it was
 * handed, and a session worker is handed COPIES, which can be one append behind: it looks between an
 * answer drive stamping the document and that drive appending its own `confirmed`, and its patch reaches
 * the writer after the drive has released the answer key. Appended then, it would settle the receipt twice —
 * a second `confirmed` at best, and at worst a `quarantined` laid over the `confirmed`, which turns the
 * answer's own retry into `answer_released`. So a settlement stands only while its request's latest
 * receipt is still the `accepted` row it settles — the same tool, fingerprint and acceptance; otherwise
 * whoever settled it since held the key with fresher evidence, and that receipt is the one that counts.
 */
export function questionReceipts(
  patch: Pick<QuestionPatch, 'settlements'>,
  ledger: ReadonlyMap<string, AnswerOperationRecord>,
): QuestionReceipts {
  const settlements = patch.settlements.filter(settlement => settles(ledger.get(settlement.requestId), settlement));
  const records = new Map(ledger);
  for (const settlement of settlements) records.set(settlement.requestId, settlement);
  return { settlements, records: [...records.values()] };
}

/** Whether `settlement` settles `current`: the open receipt it was decided from, and not a later one. */
const settles = (current: AnswerOperationRecord | undefined, settlement: AnswerOperationRecord): boolean =>
  current?.outcome === 'accepted' &&
  current.toolUseId === settlement.toolUseId &&
  current.fingerprint === settlement.fingerprint &&
  current.acceptedAt === settlement.acceptedAt;

/** The fields a question patch may remove from the document — and only when the projection names them. */
type RemovableQuestionField = 'pendingQuestion' | 'needsHumanKind' | 'needsHuman';
const REMOVABLE: readonly RemovableQuestionField[] = ['pendingQuestion', 'needsHumanKind', 'needsHuman'];

/** A state change decided under the lock: fields to lay over the document and fields to remove from it. */
export interface QuestionDocumentPatch {
  readonly fields: Partial<SessionState>;
  readonly removals: readonly RemovableQuestionField[];
}

/**
 * The patch re-decided against the document the writer holds the lock on, or `undefined` when that
 * document already says it all.
 *
 * Removals belong to the QUESTION projection alone and only when it explicitly names the field. A model
 * observation must never erase a picker or answer quarantine.
 */
export function questionDocumentPatch(
  current: SessionState,
  patch: QuestionPatch,
  policy: QuestionStepPolicy,
): QuestionDocumentPatch | undefined {
  const question = policy.structuredQuestionStatePatch(current, patch.projection, patch.records);
  const fields = { ...question, ...policy.observedRuntimeStatePatch(current, patch.runtime) };
  if (Object.keys(fields).length === 0) return undefined;
  return {
    fields,
    removals: REMOVABLE.filter(field => Object.hasOwn(question, field) && question[field] === undefined),
  };
}
