// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/session/reminders.ts — MIT, Copyright (c) 2025 opencode. Changes: pure function returning new messages instead of mutating; the plan file's path and existence are passed in (the caller creates its directory).
import BUILD_SWITCH from './prompts/build-switch.txt' with { type: 'text' };
import PLAN_MODE from './prompts/plan-mode.txt' with { type: 'text' };
import PROMPT_PLAN from './prompts/plan.txt' with { type: 'text' };
import type { Message, Part } from './model.ts';

/** The two plan-mode behaviours upstream has: the classic prompt swap, and the experimental plan-file flow. */
export type PlanMode =
  | { readonly kind: 'classic' }
  | { readonly kind: 'plan-file'; readonly path: string; readonly exists: boolean };

export interface ReminderInput {
  readonly messages: readonly Message[];
  /** The agent the turn runs as: `build` or `plan`. */
  readonly agent: string;
  readonly planMode: PlanMode;
}

const synthetic = (text: string): Part => ({ type: 'text', text, synthetic: true });

/** Appends one synthetic text part to the LAST user message, leaving every other message untouched. */
const appendToLastUser = (messages: readonly Message[], text: string): readonly Message[] => {
  const index = messages.findLastIndex(message => message.role === 'user');
  if (index < 0) return messages;
  return messages.map((message, i) =>
    i === index ? { ...message, parts: [...message.parts, synthetic(text)] } : message,
  );
};

/**
 * The `<system-reminder>` parts upstream appends to the last user message before every model call. No user message,
 * no reminder. Classic mode: `plan.txt` while the agent is `plan`; `build-switch.txt` when the agent is `build` and any
 * earlier assistant message ran as `plan`. Plan-file mode: `build-switch.txt` (plus the plan file note) on the first
 * non-plan turn after a plan turn, and `plan-mode.txt` on the first plan turn.
 */
export const applyReminders = (input: ReminderInput): readonly Message[] => {
  const { messages, agent, planMode } = input;
  if (!messages.some(message => message.role === 'user')) return messages;

  if (planMode.kind === 'classic') {
    const withPlan = agent === 'plan' ? appendToLastUser(messages, PROMPT_PLAN) : messages;
    const wasPlan = messages.some(message => message.role === 'assistant' && message.agent === 'plan');
    return wasPlan && agent === 'build' ? appendToLastUser(withPlan, BUILD_SWITCH) : withPlan;
  }

  const lastAssistant = messages.findLast(message => message.role === 'assistant');
  if (agent !== 'plan' && lastAssistant?.agent === 'plan') {
    return appendToLastUser(
      messages,
      planMode.exists
        ? `${BUILD_SWITCH}\n\nA plan file exists at ${planMode.path}. You should execute on the plan defined within it`
        : BUILD_SWITCH,
    );
  }
  if (agent !== 'plan' || lastAssistant?.agent === 'plan') return messages;
  return appendToLastUser(
    messages,
    // A replacer function: the plan path may contain `$` sequences that a string replacement would interpret.
    PLAN_MODE.replace('${planInfo}', () =>
      planMode.exists
        ? `A plan file already exists at ${planMode.path}. You can read it and make incremental edits using the edit tool.`
        : `No plan file exists yet. You should create your plan at ${planMode.path} using the write tool.`,
    ),
  );
};
