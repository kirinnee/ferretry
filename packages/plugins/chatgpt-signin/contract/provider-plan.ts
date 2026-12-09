import { ACCESS_TOKEN_VARIABLE, RESOURCE } from './constants.ts';

/**
 * The plan's shape is FH-0's `ProviderPlan` (`@ferretry/plugin-ferretry-harness/contract`). A plugin contract may not import
 * another plugin's contract (the `contract-graph` check), so the shape is written out here and `tests/unit/pure.test.ts`
 * parses this plan with FH-0's strict `ProviderPlanSchema`: if FH-0 changes the shape, that test fails.
 */
export interface ChatgptWirePlan {
  readonly wire: 'openai-responses';
  readonly keyVar: string;
  readonly baseUrl: string;
}

/**
 * What the ChatGPT-plan route REQUIRES of the request body (docs/chatgpt-sign-in.md rows 31-32). Names only: the provider
 * adapter (PR B) applies them and a fixture test there asserts it.
 */
export interface ChatgptRequestRules {
  readonly store: false;
  readonly stream: true;
  /** Fields the route rejects; the adapter must not send them. */
  readonly omit: readonly string[];
}

export const CHATGPT_REQUEST_RULES: ChatgptRequestRules = Object.freeze({
  store: false,
  stream: true,
  omit: Object.freeze([
    'background',
    'conversation',
    'max_output_tokens',
    'max_tool_calls',
    'metadata',
    'moderation',
    'multi_agent',
    'prompt',
    'prompt_cache_retention',
    'previous_response_id',
    'safety_identifier',
    'temperature',
    'top_logprobs',
    'top_p',
    'truncation',
    'user',
  ]),
});

export type ChatgptProviderPlan = ChatgptWirePlan & { readonly requires: ChatgptRequestRules };

/** The plan a `chatgpt` login hands the Ferretry harness: variable NAMES and a fixed base only, never a value. */
export const chatgptProviderPlan = (): ChatgptProviderPlan =>
  Object.freeze({
    wire: 'openai-responses',
    baseUrl: RESOURCE,
    keyVar: ACCESS_TOKEN_VARIABLE,
    requires: CHATGPT_REQUEST_RULES,
  });
