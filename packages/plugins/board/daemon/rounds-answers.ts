/**
 * The owner's pick on a question about rounds that did not start. As with a spec's yes, the hook only CHECKS (it runs before the answer is recorded) and
 * the committed answer writes. "Go on" and "Start" start ferrets, so they count only from a device that may; the others start nothing and are taken from any.
 */
import { type ApplyingAnswer, isOwner } from '@ferretry/core-asks/contract/v2';
import { BoardUnavailableError } from './lib/board/index.ts';
import {
  parseRoundsEntry,
  ROUNDS_GO_ON,
  ROUNDS_LEAVE,
  ROUNDS_MINE,
  ROUNDS_START,
  type RoundsPicks,
  type RoundsQuestion,
} from './lib/work/rounds-choice.ts';
import { ownerOf, type SpecApplied } from './spec-wiring.ts';

const refused = (words: string, kind: 'gone' | 'transient' | 'final'): SpecApplied => ({ refused: words, kind });

/** Why this answer may not start a ferret again, or nothing. The computer's own key proves nobody, as with a yes to a plan. */
export const mayNot = (answer: ApplyingAnswer): string | undefined => {
  if (answer.by === 'host') return 'say it in the app: from this computer it is not known whether it is you';
  if (answer.mayStartFerrets === true) return undefined;
  return answer.mayStartFerrets === false
    ? 'this device may not start ferrets: answer on one that may'
    : 'it is not known whether this device may start ferrets: try again, or answer on another one';
};

export const roundsAnswers =
  (
    picks: Pick<RoundsPicks, 'state' | 'apply'>,
    /** The press on Start, once per answer: the line that starts the ferret as the owner. */
    start: (asked: RoundsQuestion, answer: string) => Promise<void>,
  ) =>
  /** `undefined` when the question is not one about rounds. */
  async (entry: string, answer: ApplyingAnswer, committed: boolean): Promise<SpecApplied | undefined> => {
    const asked = parseRoundsEntry(entry);
    if (asked === undefined) return undefined;
    // A dismissal or a "Got it" picks nothing.
    if (answer.answer.effect !== 'choose') return 'applied';
    if (!isOwner(answer.by)) return refused('only the owner says whether its rounds go on', 'final');
    const said = answer.answer.choice;
    if (said !== ROUNDS_GO_ON && said !== ROUNDS_START && said !== ROUNDS_MINE && said !== ROUNDS_LEAVE)
      return refused('that is not one of the answers this question offers', 'final');
    const no = said === ROUNDS_GO_ON || said === ROUNDS_START ? mayNot(answer) : undefined;
    if (no !== undefined) return refused(no, 'final');
    try {
      const was = committed ? await picks.apply(asked, said, answer.at, ownerOf(answer)) : await picks.state(asked);
      // Also when it was written before: the board may have ended between the two, and the same answer is one line.
      if (committed && said === ROUNDS_START && was !== 'over') await start(asked, answer.answerId);
      return was === 'over' ? refused('the task has moved on since, so nothing was changed', 'gone') : 'applied';
    } catch (error) {
      if (error instanceof BoardUnavailableError) return refused(error.message, 'transient');
      throw error;
    }
  };
