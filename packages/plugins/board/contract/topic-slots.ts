/**
 * The slots of the Agenda's topic page that Board fills, written out as the Agenda names them (`agenda/contract/slots.ts`: Board
 * imports nothing of Agenda's, and a test in Agenda pairs these names with its own). What they draw is read from the topic's tree
 * (`GET /v1/board/topics/:ask`, `contract/work-topics.ts`): this plugin owns no topic route of its own.
 */

export const TOPIC_TASKS_SLOT = 'agenda.topic-tasks' as const;
export const TOPIC_HEALTH_SLOT = 'agenda.topic-health' as const;

/** What the health line is handed: the page has a Tasks tab and a Watches tab only where there is something in them, and this read knows. */
export interface TopicHealthSlotProps {
  /** A topic whose tasks cannot be read holds them as far as anybody knows: the tab is there and says why. */
  readonly onHolds?: (holds: { readonly tasks: boolean; readonly watches: boolean }) => void;
}

/**
 * The slot of a Decisions row on the topic page, and what the row hands the panel (written out as the Agenda names it in
 * `agenda/contract/slots.ts`, `AgendaDecisionSlotProps`; a test in Agenda pairs the two). Board's panel there is the spec gate: the
 * version a task waits on and the owner's Approve, in place.
 */
export const DECISION_ACTION_SLOT = 'agenda.decision-action' as const;

/**
 * The option id of the owner's yes in the agenda a spec raises (`daemon/adapters/spec-asks.ts` writes the agenda, the committed-answer
 * feed reads the reply, and the panel claims the option as its own button): one spelling for all three.
 */
export const SPEC_APPROVE = 'approve' as const;

export interface DecisionActionSlotProps {
  readonly agenda: string;
  readonly topic: string;
  readonly tasks: readonly string[];
  readonly stamp: string;
  readonly claim: (optionIds: readonly string[]) => void;
  readonly onDone: () => void;
  /**
   * Tells the Decisions TAB (not the row) what happened to a press, keyed to this agenda and the task: the sentence of a refusal, or `null`
   * when a new press starts or it went through. The tab keeps it, so a refusal that comes back after a live refresh took the row away is
   * still read (the panel is gone by then; the tab is not).
   */
  readonly outcome: (task: string, sentence: string | null) => void;
}

/** A narrowing for the panel: the props are untyped at the shell, so the panel checks what it reads. */
export const isDecisionActionSlotProps = (props: unknown): props is DecisionActionSlotProps => {
  if (typeof props !== 'object' || props === null) return false;
  const candidate = props as Record<string, unknown>;
  return (
    typeof candidate.agenda === 'string' &&
    Array.isArray(candidate.tasks) &&
    typeof candidate.claim === 'function' &&
    typeof candidate.onDone === 'function' &&
    typeof candidate.outcome === 'function'
  );
};
