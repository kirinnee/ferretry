import { createContext, useContext } from 'react';
import type { PendingQuestion } from './question-form.tsx';

/**
 * A press on a choice in a question's chat card, handed to the form that really answers it. It carries the question's
 * own tool-use id and the choice, never an answer: the form takes it with its own pick function and sending stays the
 * form's button.
 */
export interface QuestionPickRequest {
  /** Bumps on every press, so the same choice pressed twice is two requests. */
  readonly seq: number;
  readonly toolUseId: string;
  readonly index: number;
  readonly label: string;
}

/**
 * What the chat page lends the cards in its transcript while ONE question is pending and this device may answer it.
 * Absent anywhere else (the Agenda's read-only card, a ferret this device cannot control, nothing pending), which is
 * what keeps a card from being pressable.
 */
export interface QuestionPickValue {
  /** The pending question: the only one a card may pick for, matched by tool-use id and by its own words. */
  readonly question: PendingQuestion;
  /** Whether the one-line Answer drawer really stands below the transcript (it does not when the form is the page's own). */
  readonly answerBelow: boolean;
  readonly pick: (toolUseId: string, questionIndex: number, label: string) => void;
}

export const QuestionPickContext = createContext<QuestionPickValue | undefined>(undefined);

export const useQuestionPick = (): QuestionPickValue | undefined => useContext(QuestionPickContext);

/** Whether `label` of the card's question at `index` is a choice the pending form holds for the same question. */
export const pickableChoice = (
  value: QuestionPickValue | undefined,
  toolUseId: string | undefined,
  index: number,
  text: string,
  label: string,
): boolean => {
  if (value === undefined || toolUseId === undefined || value.question.toolUseId !== toolUseId) return false;
  const held = value.question.questions[index];
  return held?.question === text && (held.options ?? []).some(option => option.label === label);
};
