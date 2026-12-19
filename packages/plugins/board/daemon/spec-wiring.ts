/**
 * The spec's wiring (Work wiring E3'): how the spec service, its asks and the topic's fields meet the board's own ports, and
 * what the owner's answer to one of those asks comes to. It lives here and not in `wiring.ts`, which a feature does not grow:
 * `wiring.ts` calls `specWiring` once, hands it the answers it does not know and spreads what it returns.
 */
import { type ApplyingAnswer, type AsksApiV2, AskIdSchema, isOwner } from '@ferretry/core-asks/contract/v2';
import type { TaskId, WorkMoveResponse, WorkStageRequest } from '../contract/index.ts';
import {
  AUTONOMY_ASK,
  AUTONOMY_OWN,
  AsksSpecAsks,
  SPEC_APPROVE,
  SPEC_CHANGE,
  SPEC_NOT_NOW,
} from './adapters/spec-asks.ts';
import { AsksSpecTopics } from './adapters/spec-topics.ts';
import type { BoardCaller } from './lib/board/index.ts';
import { SpecService, parseAutonomyEntry, parseSpecEntry, type SpecEffects } from './lib/work/spec-service.ts';
import type { WorkHost, WorkPorts } from './lib/work/stage-service.ts';

/** What applying one answer came to, in the words `wiring.ts`'s apply hook speaks. */
export type SpecApplied = 'applied' | { readonly refused: string; readonly kind: 'gone' | 'transient' | 'final' };

export interface SpecWiringPorts {
  readonly ports: WorkPorts;
  readonly host: WorkHost;
  readonly asks: Pick<AsksApiV2, 'raise' | 'find' | 'close' | 'topicFields' | 'setTopicAutonomy'>;
  /** A stage move as the owner (the Work service's own `move`). */
  readonly move: (
    id: TaskId,
    request: WorkStageRequest,
    caller: BoardCaller,
    requestId: string,
  ) => Promise<WorkMoveResponse>;
  /** A note on a task as the owner (the board's own `note` act). */
  readonly note: (id: TaskId, text: string, caller: BoardCaller) => Promise<void>;
  readonly effects?: SpecEffects;
}

const OWNER: BoardCaller = { kind: 'owner' };

export function specWiring(wiring: SpecWiringPorts) {
  const service = new SpecService(
    wiring.ports,
    wiring.host,
    new AsksSpecTopics(wiring.asks),
    new AsksSpecAsks(wiring.asks),
    wiring.effects,
  );

  const refused = (refusal: string, kind: 'gone' | 'transient' | 'final'): SpecApplied => ({ refused: refusal, kind });
  const failed = (error: unknown): SpecApplied =>
    refused(error instanceof Error ? error.message : String(error), 'final');

  /** The owner's choice on a spec: Approve says the yes, Change tells the task, Not now parks it. Once per answer id. */
  const answerSpec = async (entry: string, answer: ApplyingAnswer): Promise<SpecApplied | undefined> => {
    const spec = parseSpecEntry(entry);
    if (spec === undefined) return undefined;
    // Any other act of the owner (a dismissal, a done) is not an answer to the question: nothing to apply.
    if (answer.answer.effect !== 'choose') return 'applied';
    if (!isOwner(answer.by)) return refused('only the owner answers a spec’s yes', 'final');
    const choice = answer.answer.choice;
    if (!(await service.waitingFor(spec.id, spec.version)))
      return refused('that spec version is not waiting for a yes any more, so nothing was moved', 'gone');
    try {
      if (choice === SPEC_APPROVE) {
        await service.approve(spec.id, { version: spec.version }, OWNER, `board.spec-approve.${answer.answerId}`, true);
      } else if (choice === SPEC_CHANGE) {
        await wiring.note(
          spec.id,
          `the owner asked for changes to spec version ${String(spec.version)}${answer.answer.text === undefined ? '' : `: ${answer.answer.text}`}`,
          OWNER,
        );
      } else if (choice === SPEC_NOT_NOW) {
        await wiring.move(
          spec.id,
          { stage: 'parked', reason: 'the owner said not now to its spec' },
          OWNER,
          `board.spec-park.${answer.answerId}`,
        );
      } else return refused('that is not one of the answers this question offers', 'final');
      return 'applied';
    } catch (error) {
      return failed(error);
    }
  };

  /** The owner's word on a topic: written by Asks, which checks the answer is his and the option is one of the two. */
  const answerAutonomy = async (entry: string, answer: ApplyingAnswer): Promise<SpecApplied | undefined> => {
    const topic = parseAutonomyEntry(entry);
    if (topic === undefined) return undefined;
    if (answer.answer.effect !== 'choose') return 'applied';
    if (!isOwner(answer.by)) return refused('only the owner says how a topic runs', 'final');
    const value =
      answer.answer.choice === AUTONOMY_OWN ? 'own' : answer.answer.choice === AUTONOMY_ASK ? 'ask' : undefined;
    if (value === undefined) return refused('that is not one of the answers this question offers', 'final');
    const id = AskIdSchema.safeParse(topic);
    if (!id.success || wiring.asks.setTopicAutonomy === undefined)
      return refused('this build cannot record a topic’s word', 'final');
    try {
      await wiring.asks.setTopicAutonomy(
        id.data,
        value,
        { answerId: answer.answerId },
        { requestId: `board.autonomy.${answer.answerId}` },
      );
      return 'applied';
    } catch (error) {
      return refused(error instanceof Error ? error.message : String(error), 'transient');
    }
  };

  return {
    service,
    /** An answer to a spec's or a topic's ask; `undefined` when the entry is neither (the caller goes on to the gates). */
    apply: async (entry: string, answer: ApplyingAnswer): Promise<SpecApplied | undefined> =>
      (await answerSpec(entry, answer)) ?? (await answerAutonomy(entry, answer)),
  };
}
