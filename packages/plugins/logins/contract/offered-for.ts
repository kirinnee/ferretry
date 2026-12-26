/**
 * WHICH AGENTS A LOGIN IS OFFERED FOR, NEWLY (Kirin's rule, 26 Dec 2026), decided here and nowhere else.
 *
 * A maker's own account or key is offered for the maker's own agent only: Anthropic (sign-in or key) for Claude Code, OpenAI
 * (sign-in or key) for Codex, Google for Antigravity (see below). The keys of the open makers (GLM, MiniMax, DeepSeek, Kimi, Qwen,
 * OpenRouter, Mistral) and a person's own address are offered for every agent that takes them: they are the login's
 * `harnesses`, unchanged.
 *
 * This is an OFFER, not a check. `harnesses` stays what a runtime is checked against, so a runtime somebody set up another way
 * (an Anthropic key under OpenCode, say) goes on running and is never refused; it is only not offered newly.
 *
 * The maker is read from data a login already carries: the model catalog its preset names (`catalog: anthropic`), else the
 * provider its file declares. Pure.
 */
import type { HarnessKey } from '@ferretry/core-ferrets/contract';

/**
 * The model catalog (or declared provider) of a maker, and the one agent that maker's own accounts and keys are offered for.
 * Google is not here: its one account is the computer's own Antigravity sign-in, which has no login record to list (`signIn: 'machine'`).
 */
const MAKERS_AGENT: Readonly<Record<string, string>> = { anthropic: 'claude-code', openai: 'codex' };

/**
 * The agents a login is offered for, when that is fewer than the ones it drives (`harnesses`); `undefined` when it is offered
 * for every one of them. A maker whose own agent the login does not drive narrows nothing: the offer never invents an agent.
 */
export function offeredFor(login: {
  readonly harnesses: readonly HarnessKey[];
  /** The model catalog the login's preset names. */
  readonly catalog?: string | undefined;
  /** The provider the login's file declares. */
  readonly provider?: string | undefined;
}): readonly HarnessKey[] | undefined {
  const agent = MAKERS_AGENT[login.catalog ?? login.provider ?? ''];
  if (agent === undefined || login.harnesses.length < 2) return undefined;
  const own = login.harnesses.filter(key => key === agent);
  return own.length === 0 ? undefined : own;
}
