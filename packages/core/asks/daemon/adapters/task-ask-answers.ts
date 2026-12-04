import { createHash } from 'node:crypto';
import type {
  AnswerEffect,
  AnswerId,
  AskAnswer,
  AskId,
  AskSourceSpec,
  EntryId,
  SourceKey,
} from '../../contract/index.ts';
import type { AgendaService } from '../lib/agenda/index.ts';
import { askedTaskAsks, taskAskOf, taskAskReference } from '../lib/protocol/agenda-task-asks.ts';
import { gateChoice, gateReopenOption } from '../lib/protocol/agenda-gate.ts';
import type { AgendaResponse } from '../lib/protocol/agenda.ts';
import type { AgendaGatePort, GateAnswer, GateAnswerOutcome } from '../lib/routes/agenda-gates.ts';
import { parseObligation } from './asks-port.ts';

/** The source the Board plugin registers its task asks under (`ask.sources:card`). */
export const TASK_SOURCE = 'card' as SourceKey;

const refused = (code: 'forbidden' | 'invalid' | 'moved-on' | 'not-moved', message: string): GateAnswerOutcome => ({
  handled: true,
  refused: { code, message },
});

const effectOf = (response: AgendaResponse): AnswerEffect =>
  response.kind === 'multiple-choice' ? 'choose' : response.kind === 'permission' ? response.decision : 'clarify';

/**
 * The owner's answer to a task ask (lead decision #13, the #1552 order): the TASK MOVES FIRST, through the `task`
 * source's `apply`, and only an applied answer is recorded on the agenda — as the daemon, the one actor the state
 * machine takes a task ask's answer from. A refusal, or no Board to apply it, leaves the ask open and says why.
 *
 * Who may answer stays today's rule: only the owner, and a paired device only where it may use the board
 * (`permitted`, asked once the answer is known to be to a task ask and before the board is touched).
 */
export function taskAskAnswers(
  agenda: Pick<AgendaService, 'list' | 'cardAsk'>,
  source: () => AskSourceSpec | 'unavailable',
  now: () => string,
): AgendaGatePort {
  const itemOn = async (sessionId: string, id: string) => {
    const listed = await agenda.list(sessionId);
    if (!listed.ok) return undefined;
    return [...listed.value.items, ...listed.value.resolved].find(each => each.id === id);
  };
  const askOn = async (sessionId: string, id: string, reference?: string) => {
    const item = await itemOn(sessionId, id);
    if (item === undefined) return undefined;
    const open = askedTaskAsks(item);
    return reference === undefined ? open[0] : taskAskOf(item, reference);
  };
  return {
    isGate: async (sessionId, id) => {
      const item = await itemOn(sessionId, id);
      return (
        item !== undefined &&
        (parseObligation(item.sourceRef)?.source === TASK_SOURCE || askedTaskAsks(item).length > 0)
      );
    },
    answer: async (answer: GateAnswer): Promise<GateAnswerOutcome> => {
      // Only an explicitly addressed task answer acts on its source. Plain words answer the item's own question.
      if (answer.cardAsk === undefined && answer.gate !== true) return { handled: false };
      const ask = await askOn(answer.sessionId, answer.id, answer.cardAsk);
      if (ask === undefined) return refused('moved-on', `${answer.id} no longer carries that question; read it again`);
      if (answer.actor.kind !== 'human')
        return refused(
          'forbidden',
          `only the owner answers ${answer.id}'s task ask: it decides where the task goes next`,
        );
      const denied = answer.permitted?.();
      if (denied !== undefined) return refused('forbidden', denied);
      const response = answer.response;
      const note = answer.note?.trim() ?? '';
      const text = [response.kind === 'other' ? response.answer.trim() : '', note]
        .filter(part => part !== '')
        .join('\n\n');
      if (response.kind !== 'multiple-choice' && response.kind !== 'other')
        return refused('invalid', `${answer.id} asks you to choose one of its options`);
      if (response.kind === 'other' && gateReopenOption(ask.gate) === undefined)
        return refused('invalid', `${answer.id} is answered with one of its options`);
      const choice = response.kind === 'multiple-choice' ? gateChoice(ask.gate, response.choice) : undefined;
      if (choice?.kind === 'unknown')
        return refused(
          'invalid',
          `${answer.id} has no option ${response.kind === 'multiple-choice' ? response.choice : ''}`,
        );
      if (
        (response.kind === 'other' || (choice?.kind === 'option' && choice.option.outcome === 'reopen-with-agenda')) &&
        text === ''
      )
        return refused('invalid', 'say what is not good so the ferret can fix it');
      if (text.length > 2_048) return refused('invalid', 'keep your answer within 2048 characters');
      // Today's board/gate-items.ts filesRefusal: files only accompany a reopen from this agenda's own ferret.
      const files = answer.attachments;
      if (files !== undefined) {
        const reopens =
          response.kind === 'other' || (choice?.kind === 'option' && choice.option.outcome === 'reopen-with-agenda');
        if (!reopens) return refused('invalid', `only a Not good takes files, and ${answer.id} was answered otherwise`);
        if (files.from !== answer.sessionId)
          return refused('invalid', `the files for ${answer.id} must be uploaded to the session it is on`);
        // The frozen card-source answer has no file-carry seam yet. Refuse before applying or recording anything.
        return refused('invalid', 'this daemon cannot carry files with an answer (update it: fy daemon update)');
      }
      const reference = taskAskReference(ask);
      const at = now();
      const receipt = createHash('sha256')
        .update(
          JSON.stringify([
            answer.sessionId,
            answer.id,
            reference,
            response,
            note,
            answer.attachments === undefined ? null : [answer.attachments.from, answer.attachments.ids],
          ]),
        )
        .digest('hex');
      if (ask.answer !== undefined) {
        if (ask.answer.receipt !== receipt) return refused('moved-on', `${answer.id}'s question is already answered`);
        return {
          handled: true,
          mutation: await agenda.cardAsk(
            answer.sessionId,
            answer.id,
            {
              kind: 'answered',
              reference,
              answer: ask.answer,
            },
            true,
          ),
        };
      }
      const spec = source();
      if (spec === 'unavailable' || spec.apply === undefined)
        return refused('not-moved', `the board cannot move the task right now, so ${answer.id} stays open`);
      const asked: AskAnswer = {
        id: `an_${receipt.slice(0, 24)}` as AnswerId,
        ferret: answer.sessionId,
        ask: answer.id as AskId,
        source: TASK_SOURCE,
        entry: reference as EntryId,
        effect: effectOf(response),
        ...(response.kind === 'multiple-choice' ? { choice: response.choice } : {}),
        ...(text === '' ? {} : { text }),
        by: answer.holder === undefined ? { kind: 'host' } : { kind: 'device', holder: answer.holder },
        at: at as AskAnswer['at'],
      };
      const applied = await spec.apply(asked);
      if (applied !== 'applied') return refused('not-moved', applied.refused);
      const mutation = await agenda.cardAsk(
        answer.sessionId,
        answer.id,
        choice?.kind === 'not-yet'
          ? { kind: 'not-yet', reference, ...(note === '' ? {} : { note }) }
          : {
              kind: 'answered',
              reference,
              answer: {
                at,
                response,
                ...(note === '' ? {} : { note }),
                receipt,
                ...(answer.askVersion === undefined ? {} : { askVersion: answer.askVersion }),
              },
            },
        // The person's answer is committed WITH its request's receipt (the daemon's other card asks are not).
        true,
      );
      return { handled: true, mutation };
    },
  };
}
