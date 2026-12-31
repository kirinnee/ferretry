import { createContext, useContext } from 'react';
import type { PendingQuestion } from './question-form.tsx';

/**
 * A press on a choice in a question's chat card, handed to the form that really answers it. It carries the PENDING
 * question's own tool-use id and the form's own label for the choice, never an answer: the form takes it with its own
 * pick function and sending stays the form's button.
 */
export interface QuestionPickRequest {
  /** Bumps on every press, so the same choice pressed twice is two requests. */
  readonly seq: number;
  readonly toolUseId: string;
  readonly index: number;
  readonly label: string;
  /** The press may ANSWER (the choice had stood still for half a second on a card that answers at once); otherwise it only picks. */
  readonly answers?: boolean;
}

/**
 * What the chat page lends the cards in its transcript while ONE question is pending and this device may answer it.
 * Absent anywhere else (the Agenda's read-only card, a ferret this device cannot control, nothing pending), which is
 * what keeps a card from being pressable.
 */
export interface QuestionPickValue {
  /** The pending question: the only one a card may pick for, matched by its own words and labels. */
  readonly question: PendingQuestion;
  /** The call id of the card that IS the pending question (`pendingCardId`); no other card is pressable. `undefined`: none. */
  readonly cardId: string | undefined;
  /** Whether the one-line Answer drawer really stands below the transcript (it does not when the form is the page's own). */
  readonly answerBelow: boolean;
  /** Whether a press on a choice answers the question at once: one question, one choice, the message box answering (never a form of several). */
  readonly answersAtOnce: boolean;
  /** Picks the form's own label of question `questionIndex` in the pending form; `answers`: it may also answer (see `answersAtOnce`). */
  readonly pick: (questionIndex: number, label: string, answers?: boolean) => void;
}

export const QuestionPickContext = createContext<QuestionPickValue | undefined>(undefined);

export const useQuestionPick = (): QuestionPickValue | undefined => useContext(QuestionPickContext);
