import type { JsonValue } from '@ferretry/std';
import type { RunnerRequestAnswer } from '@ferretry/core-ferrets/contract';
import type { PermissionParams } from '../../contract/index.ts';

/**
 * AN AGENT'S `session/request_permission`, AS THE CARD A PERSON ANSWERS.
 *
 * The agent offers options by kind. Only the one-time ones are ever put to a person: an `allow_always` or `reject_always`
 * would persist in the agent's own home, so it is neither offered nor ever chosen. A person's "deny" is the agent's
 * `reject_once`, or — when it offered none — a cancel of the request. Nothing here answers for a person.
 *
 * Pure and total: the request in, the held request out.
 */

export type Choice =
  | { readonly kind: 'option'; readonly optionId: string; readonly label: string; readonly mapped: 'allow' | 'deny' }
  | { readonly kind: 'cancel'; readonly label: string; readonly mapped: 'deny' };

/** A request the runner holds until a person (or the agent's end) settles it. */
export interface HeldRequest {
  /** The agent's own JSON-RPC id for the request: what the answer is addressed to. */
  readonly rpcId: string | number;
  /** The card's id: fresh for EACH held request (never derived from its content), so it names this ferret's this request only. */
  readonly requestId: string;
  readonly toolTitle: string;
  /** The ids and words the card shows, numbered 1..n in order: `number - 1` indexes this. */
  readonly choices: readonly Choice[];
  /** The request as the permission card's wire reads it (`PermissionRequestSchema`). */
  readonly view: JsonValue;
}

const ACTIONS: Readonly<Record<string, 'run' | 'read' | 'edit' | 'fetch' | 'use'>> = {
  read: 'read',
  search: 'read',
  edit: 'edit',
  delete: 'edit',
  move: 'edit',
  execute: 'run',
  fetch: 'fetch',
  other: 'use',
};

const bounded = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/** What a tool is about, in one bounded line: its input as the agent sent it, masked by the caller's `mask`. */
function whatOf(input: unknown, mask: (text: string) => string): string | undefined {
  if (input === undefined || input === null) return undefined;
  const text = typeof input === 'string' ? input : JSON.stringify(input);
  const masked = mask(bounded(text, 500)).trim();
  return masked === '' ? undefined : bounded(masked, 500);
}

export function holdRequest(
  rpcId: string | number,
  /** A value never used before by any request: the caller's own (16 random hex digits, the card id's format). The id a person's answer must carry. */
  requestId: string,
  params: PermissionParams,
  harness: string,
  mask: (text: string) => string,
): HeldRequest {
  const { toolCall, options } = params;
  const offered = options.filter(option => option.kind === 'allow_once' || option.kind === 'reject_once');
  const choices: Choice[] = offered.map(option => ({
    kind: 'option',
    optionId: option.optionId,
    label: bounded(option.name, 300),
    mapped: option.kind === 'allow_once' ? 'allow' : 'deny',
  }));
  // A person must be able to refuse, and a card has at least two rows: a cancel stands in for a refusal the agent did not offer.
  if (!choices.some(choice => choice.mapped === 'deny'))
    choices.push({ kind: 'cancel', label: 'Deny', mapped: 'deny' });
  if (choices.length < 2) choices.push({ kind: 'cancel', label: 'Cancel', mapped: 'deny' });
  const title = bounded((toolCall.title ?? toolCall.kind ?? 'tool call').trim() || 'tool call', 120);
  const what = whatOf(toolCall.rawInput, mask);
  const view: JsonValue = {
    id: requestId,
    harness,
    tool: mask(title) || 'tool call',
    // A kind this list has no word for is a tool USE, shown with its whole input: `other` is for a screen nobody could read, and it
    // can only be denied at the terminal, which an ACP ferret has not got.
    action: ACTIONS[toolCall.kind ?? 'other'] ?? 'use',
    ...(what === undefined ? {} : { what }),
    question: bounded(`Allow ${mask(title)}?`, 300),
    options: choices.map((choice, index) => ({
      number: index + 1,
      label: mask(choice.label) || choice.label,
      kind: choice.mapped,
    })),
    selected: 1,
  };
  return { rpcId, requestId, toolTitle: title, choices, view };
}

/** The choice a person's answer names, or `invalid_choice` when it names no row the card showed. */
export function choiceOf(held: HeldRequest, answer: RunnerRequestAnswer): Choice | 'invalid_choice' {
  if (answer.kind === 'deny') return held.choices.find(choice => choice.mapped === 'deny') ?? 'invalid_choice';
  return held.choices[answer.number - 1] ?? 'invalid_choice';
}

/** The JSON-RPC result that carries a choice back to the agent. */
export const outcomeOf = (choice: Choice): JsonValue =>
  choice.kind === 'option'
    ? { outcome: { outcome: 'selected', optionId: choice.optionId } }
    : { outcome: { outcome: 'cancelled' } };

/** The agent's one-time allow, for a launch that took `allow-once`: never an `always`. `undefined` when it offered none. */
export const allowOnce = (params: PermissionParams): string | undefined =>
  params.options.find(option => option.kind === 'allow_once')?.optionId;
