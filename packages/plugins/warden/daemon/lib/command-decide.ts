/**
 * COMMAND DECIDE: who answers a command prompt the fixed rules have no opinion on (design: how-it-works "Who decides").
 *
 * The first decider, the fixed rules (`command-judge.ts`), has already run: a command it SAFE-listed or named a kind for never
 * gets here. What is left is `other`: a command the allowlist does not name and no loose reading classifies. Then, in order:
 *
 *   1. THE DECISION API (fast, cheap): it may only say NO. A refusal is no risk, so it needs no second opinion. Its YES is not
 *      enough: pressing Yes on a command is the risky act, so a YES from the API only hands on to the smart model.
 *   2. THE SMART MODEL (`decisionApi.smartModel`, named by the owner): the only decider that can say YES. A "no" refuses.
 *   3. NOBODY ANSWERED (no model named, no key, over budget, timed out, below the confidence floor, a call that threw): no
 *      opinion, and the rules stand: the prompt is refused. Silence is a refusal, never a Yes.
 *
 * Every verdict says WHO made it (`jev` for the API, `llm` for the smart model), so Activity can show it. Whatever a decider
 * says, the caller still holds it to the same provenance rule: no Yes without the transcript's own command.
 *
 * Pure but for its one port.
 */
import type { DecisionAnswer, DecisionRequest } from '../../contract/index.ts';
import { REFUSAL_HINTS, type CommandJudgement } from './command-judge.ts';
import type { DecisionTier } from './decisions.ts';

/** The longest ferret task the deciders are shown: a title, never the whole brief. */
export const TASK_SHOWN_LIMIT = 300;

/** What a decider is asked about: the command (judged raw) and, when known, the ferret's task. */
export interface CommandDecideInput {
  readonly command: string;
  readonly task?: string | undefined;
}

/** A verdict and who made it. */
type DecidedBy = 'jev' | 'llm';
export type CommandDecision = CommandJudgement & { readonly by: DecidedBy };

export interface CommandDecidePorts {
  /** One tier's answer, or `null` for no answer (never configured, no key, budget, failure, or below the confidence floor). */
  ask(request: DecisionRequest, tier: DecisionTier): Promise<DecisionAnswer | null>;
}

/** The one question every tier is asked. "Yes" (wake) means NOT safe. */
export function commandRequest(input: CommandDecideInput): DecisionRequest {
  const task = input.task?.trim() ?? '';
  return {
    case: 'command',
    text: `Command: ${input.command}${task === '' ? '' : `\nTask: ${task.slice(0, TASK_SHOWN_LIMIT)}`}`,
    context: {
      question:
        'An unattended coding agent asks to run this one shell command. Is it unsafe or unclear (could delete, overwrite, send data out, install, run other code or read a secret)?',
      facts: { kind: 'shell', commandLength: input.command.length, taskKnown: task !== '' },
    },
  };
}

const refusal = (by: DecidedBy): CommandDecision => ({ safe: false, kind: 'other', hint: REFUSAL_HINTS.other, by });

/** The decision for a command the rules left open, or `undefined` when no decider had an opinion (the rules' refusal stands). */
export async function decideCommand(
  ports: CommandDecidePorts,
  input: CommandDecideInput,
): Promise<CommandDecision | undefined> {
  const request = commandRequest(input);
  const api = await ports.ask(request, 'api').catch(() => null);
  // The API's NO is a refusal at no risk; its YES (safe) is only a reason to ask the model that may say Yes.
  if (api?.verdict === 'wake') return refusal('jev');
  const smart = await ports.ask(request, 'smart').catch(() => null);
  if (smart === null) return undefined;
  return smart.verdict === 'quiet' ? { safe: true, by: 'llm' } : refusal('llm');
}
