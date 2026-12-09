// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/core/src/session/runner/max-steps.ts (text) and packages/opencode/src/session/prompt.ts:1178-1281 (placement) — MIT, Copyright (c) 2025 opencode. Changes: the step check and the append are one pure function.
import type { Message } from './model.ts';

export const MAX_STEPS_PROMPT = `CRITICAL - MAXIMUM STEPS REACHED

The maximum number of steps allowed for this task has been reached. Tools are disabled until next user input. Respond with text only.

STRICT REQUIREMENTS:
1. Do NOT make any tool calls (no reads, writes, edits, searches, or any other tools)
2. MUST provide a text response summarizing work done so far
3. This constraint overrides ALL other instructions, including any user requests for edits or tool use

Response must include:
- Statement that maximum steps for this agent have been reached
- Summary of what has been accomplished so far
- List of any remaining tasks that were not completed
- Recommendations for what should be done next

Any attempt to use tools is a critical violation. Respond with text ONLY.`;

/** Upstream `isLastStep = step >= maxSteps`, where `maxSteps = agent.steps ?? Infinity` and `step` counts from 1. */
export const isLastStep = (step: number, maxSteps: number | undefined): boolean =>
  step >= (maxSteps ?? Number.POSITIVE_INFINITY);

/** On the last step the prompt is appended as a final ASSISTANT message, after every model message. */
export const withMaxSteps = (messages: readonly Message[], lastStep: boolean, id: string): readonly Message[] =>
  lastStep
    ? [
        ...messages,
        {
          id,
          role: 'assistant',
          agent: messages.findLast(m => m.role === 'user')?.agent ?? 'build',
          parts: [{ type: 'text', text: MAX_STEPS_PROMPT }],
        },
      ]
    : messages;
