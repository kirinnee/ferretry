/**
 * The spec's wiring (Work wiring E3'): how the spec service, its asks and the topic's fields meet the board's own ports, and
 * what the owner's answer to one of those asks comes to. It lives here and not in `wiring.ts`, which a feature does not grow:
 * `wiring.ts` calls `specWiring` once, hands it the answers it does not know and spreads what it returns.
 *
 * ONE MECHANISM for every answer this consumes. The owner answers an AGENDA on the topic; Asks calls the board's `apply` hook
 * BEFORE it records the answer (and may call it twice for one answer), so the hook only CHECKS — whose answer it is, and that the
 * choice is one the question offered — and writes nothing. The effects are written from the COMMITTED answer (the answers feed,
 * after Asks recorded it), each as one task write (or one topic word) stamped with the answer id: a replay finds what the first
 * write answered before it looks at the task again, so an answer is applied once whoever delivers it and however often.
 */
import {
  type ApplyingAnswer,
  type AsksApiV2,
  AskForbiddenError,
  AskIdSchema,
  isOwner,
} from '@ferretry/core-asks/contract/v2';
import type { BoardProjectId, TaskId } from '../contract/index.ts';
import {
  AUTONOMY_ASK,
  AUTONOMY_OWN,
  AsksSpecAsks,
  SPEC_APPROVE,
  SPEC_CHANGE,
  SPEC_NOT_NOW,
} from './adapters/spec-asks.ts';
import { AsksSpecTopics } from './adapters/spec-topics.ts';
import { BoardError, BoardUnavailableError } from './lib/board/index.ts';
import { SpecService, parseAutonomyEntry, parseSpecEntry, type SpecEffects } from './lib/work/spec-service.ts';
import type { WorkHost, WorkPorts } from './lib/work/stage-service.ts';

/** What applying one answer came to, in the words `wiring.ts`'s apply hook speaks. */
export type SpecApplied = 'applied' | { readonly refused: string; readonly kind: 'gone' | 'transient' | 'final' };

export interface SpecWiringPorts {
  readonly ports: WorkPorts;
  readonly host: WorkHost;
  readonly asks: Pick<
    AsksApiV2,
    'raiseAgenda' | 'find' | 'close' | 'topicFields' | 'setTopicAutonomy' | 'standingTopic'
  >;
  /** A project's name, for the title of its standing approvals topic (its id when none is known). */
  readonly projectName?: (project: BoardProjectId) => Promise<string>;
  readonly effects?: SpecEffects;
}

const OWNER = { kind: 'owner' } as const;
const LIMITED_OWNER = { kind: 'owner', via: 'limited-device' } as const;

/**
 * The actor a committed owner answer writes as. The host is the owner; a paired device is the owner only when Asks recorded that it held
 * `fleet.configure` as it answered (`mayStartFerrets`). A device that did not, or whose right Asks did not know (an answer from before the mark),
 * is the owner via a limited device: the yes still approves the plan, but the task is not started by itself (`startAuthorityRefusal`).
 */
const ownerOf = (answer: Pick<ApplyingAnswer, 'by' | 'mayStartFerrets'>) =>
  answer.by === 'host' || answer.mayStartFerrets === true ? OWNER : LIMITED_OWNER;
const SPEC_CHOICES: readonly string[] = [SPEC_APPROVE, SPEC_CHANGE, SPEC_NOT_NOW];
const AUTONOMY_CHOICES: readonly string[] = [AUTONOMY_OWN, AUTONOMY_ASK];

export function specWiring(wiring: SpecWiringPorts) {
  const service = new SpecService(
    wiring.ports,
    wiring.host,
    new AsksSpecTopics(wiring.asks, wiring.projectName),
    new AsksSpecAsks(wiring.asks),
    wiring.effects,
  );

  const refused = (refusal: string, kind: 'gone' | 'transient' | 'final'): SpecApplied => ({ refused: refusal, kind });

  /** A write that failed: the answer is stale (a version that moved on), the board was unavailable (try again), or it is the board's verdict. */
  const failed = (error: unknown): SpecApplied => {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof BoardUnavailableError) return refused(message, 'transient');
    if (error instanceof BoardError && (error.code === 'version-conflict' || error.code === 'invalid'))
      return refused(message, 'gone');
    return refused(message, 'final');
  };

  /** What is checked before anything is written, by the hook and the feed alike: whose answer, and whether the choice is one offered. */
  const checked = (answer: ApplyingAnswer, choices: readonly string[], who: string): SpecApplied | undefined => {
    if (!isOwner(answer.by)) return refused(who, 'final');
    const choice = answer.answer.choice;
    return choice !== undefined && choices.includes(choice)
      ? undefined
      : refused('that is not one of the answers this question offers', 'final');
  };

  /**
   * The owner's choice on a spec: Approve says the yes, Change tells the task, Not now parks it. Each is one task write stamped with
   * the answer id, so the same answer from the hook, the feed or a retry is one write. Before the answer is recorded (the hook) it
   * writes nothing: it only says whether the version is still waiting for a yes.
   */
  const answerSpec = async (
    entry: string,
    answer: ApplyingAnswer,
    committed: boolean,
  ): Promise<SpecApplied | undefined> => {
    const spec = parseSpecEntry(entry);
    if (spec === undefined) return undefined;
    // Any other act of the owner (a dismissal, a done) is not an answer to the question: nothing to apply.
    if (answer.answer.effect !== 'choose') return 'applied';
    const refusal = checked(answer, SPEC_CHOICES, 'only the owner answers a spec’s yes');
    if (refusal !== undefined) return refusal;
    if (!committed)
      return (await service.waitingFor(spec.id, spec.version))
        ? 'applied'
        : refused('that spec version is not waiting for a yes any more, so nothing was moved', 'gone');
    const id: TaskId = spec.id;
    const at = `${answer.answerId}`;
    try {
      const choice = answer.answer.choice;
      if (choice === SPEC_APPROVE)
        await service.approve(id, { version: spec.version }, ownerOf(answer), `board.spec-approve.${at}`);
      else if (choice === SPEC_CHANGE)
        await service.change(
          id,
          { version: spec.version, text: answer.answer.text },
          ownerOf(answer),
          `board.spec-change.${at}`,
        );
      else await service.park(id, { version: spec.version }, ownerOf(answer), `board.spec-park.${at}`);
      return 'applied';
    } catch (error) {
      return failed(error);
    }
  };

  /** The owner's word on a topic: written by Asks, which checks the answer is his and the option is one of the two, from the recorded answer. */
  const answerAutonomy = async (
    entry: string,
    answer: ApplyingAnswer,
    committed: boolean,
  ): Promise<SpecApplied | undefined> => {
    const topic = parseAutonomyEntry(entry);
    if (topic === undefined) return undefined;
    if (answer.answer.effect !== 'choose') return 'applied';
    const refusal = checked(answer, AUTONOMY_CHOICES, 'only the owner says how a topic runs');
    if (refusal !== undefined) return refusal;
    const id = AskIdSchema.safeParse(topic);
    if (!id.success || wiring.asks.setTopicAutonomy === undefined)
      return refused('this build cannot record a topic’s word', 'final');
    // Before the answer is recorded there is no proof to write from: the hook only checks, the recorded answer is what is written.
    if (!committed) return 'applied';
    try {
      await wiring.asks.setTopicAutonomy(
        id.data,
        answer.answer.choice === AUTONOMY_OWN ? 'own' : 'ask',
        { answerId: answer.answerId },
        { requestId: `board.autonomy.${answer.answerId}` },
      );
      return 'applied';
    } catch (error) {
      // Asks' own refusal of a proof it does not accept is the board's final word; anything else may clear by itself.
      return refused(
        error instanceof Error ? error.message : String(error),
        error instanceof AskForbiddenError ? 'final' : 'transient',
      );
    }
  };

  return {
    service,
    /**
     * An answer to a spec's or a topic's agenda; `undefined` when the entry is neither (the caller goes on to the gates).
     * `committed` says Asks has recorded the answer (the feed): only then is anything written.
     */
    apply: async (entry: string, answer: ApplyingAnswer, committed: boolean): Promise<SpecApplied | undefined> =>
      (await answerSpec(entry, answer, committed)) ?? (await answerAutonomy(entry, answer, committed)),
  };
}
