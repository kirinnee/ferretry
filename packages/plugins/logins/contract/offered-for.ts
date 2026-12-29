/**
 * WHICH AGENTS A LOGIN IS OFFERED FOR, NEWLY (Kirin's rule, 26 Dec 2026), decided here and nowhere else.
 *
 * A maker's own account or key is offered for the maker's own agent only: Anthropic (sign-in or key) for Claude Code, OpenAI
 * (sign-in or key) for Codex, Google for Antigravity (see below). The keys of the open makers (GLM, MiniMax, DeepSeek, Kimi, Qwen,
 * OpenRouter, Mistral) and a person's own address are offered for every agent that takes them: they are the login's
 * `harnesses`, unchanged.
 *
 * OpenCode is not offered for a login that can never start on it: a maker's preset that has no `opencode:` half gives OpenCode its key under a
 * name it does not read (Together, DeepInfra, FriendliAI), and a login at another address than its maker's own is given none, because OpenCode
 * always talks to the maker's own address. The FACT is the preset's own (no `opencode:` half, and the login holds none); the catalogs below say only which presets are a maker's, so an own address (a gateway) keeps OpenCode, and a maker
 * that later ships an `opencode:` half (GLM has one) is offered it without a change here.
 *
 * This is an OFFER, not a check. `harnesses` stays what a runtime is checked against, so a runtime somebody set up another way
 * (an Anthropic key under OpenCode, say) goes on running and is never refused; it is only not offered newly.
 *
 * The maker is read from data a login already carries: the model catalog its preset names (`catalog: anthropic`), else the
 * provider its file declares. Pure.
 */
import type { HarnessKey } from '@ferretry/core-ferrets/contract';
import { isSupportedHarnessKey } from './harness-words.ts';

/**
 * The model catalog (or declared provider) of a maker, and the one agent that maker's own accounts and keys are offered for.
 * Google is not here: its one account is the computer's own Antigravity sign-in, which has no login record to list (`signIn: 'machine'`).
 */
const MAKERS_AGENT: Readonly<Record<string, string>> = { anthropic: 'claude-code', openai: 'codex' };

/**
 * The catalogs whose OpenCode half a login may lack: the makers whose presets carry no `opencode:` half, and the ones whose half a login
 * has only at its preset's own address (`standsAtPresetAddress`). A login without it is not offered OpenCode.
 */
const MAKERS_WITHOUT_OPENCODE_KEY: ReadonlySet<string> = new Set([
  'zai',
  'deepseek',
  'minimax',
  'kimi',
  'openrouter',
  'qwen',
  'mistral-codex',
  'baseten',
  'fireworks',
  'novita',
  'synthetic',
  'together',
  'deepinfra',
  'friendli',
]);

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
  /** Whether the preset the login was made from has an `opencode:` half, or the login holds one; absent for a login made from no preset. */
  readonly opencodeHalf?: boolean | undefined;
}): readonly HarnessKey[] | undefined {
  const agent = MAKERS_AGENT[login.catalog ?? login.provider ?? ''];
  if (agent !== undefined && login.harnesses.length >= 2) {
    const own = login.harnesses.filter(key => key === agent);
    if (own.length > 0) return own;
  }
  if (login.opencodeHalf === false && MAKERS_WITHOUT_OPENCODE_KEY.has(login.catalog ?? '')) {
    const rest = login.harnesses.filter(key => key !== 'opencode');
    return rest.length > 0 && rest.length < login.harnesses.length ? rest : undefined;
  }
  return undefined;
}

/**
 * WHICH MAKERS A TOOL'S KEYS PAGE LISTS (`keys:<tool>`), by the same fact the offer above rests on: a maker's own halves.
 *
 * A tool that has halves in the catalog (Kiro, Copilot, OpenCode, Deepseek's dsh) is offered exactly the makers that have a half
 * for it, and the maker that has no other half (Kiro's own key, GitHub's own token) is the tool's OWN key and comes first. A tool
 * that is nobody's half (Ferretry Free and Strict spend the provider variables of the two CLIs) is offered a maker that has a
 * CLI half. A half that is not offered here never lists its maker.
 */
export function makersOfferedFor<
  Maker extends {
    readonly halves: readonly { readonly harness: string; readonly offered: { readonly available: boolean } }[];
    readonly offered: { readonly available: boolean };
  },
>(tool: string, makers: readonly Maker[]): readonly Maker[] {
  const halfTool = makers.some(maker => maker.halves.some(half => half.harness === tool));
  const offered = makers.filter(
    maker =>
      maker.offered.available &&
      maker.halves.some(
        half => half.offered.available && (halfTool ? half.harness === tool : isSupportedHarnessKey(half.harness)),
      ),
  );
  const own = (maker: Maker): boolean => halfTool && maker.halves.every(half => half.harness === tool);
  return [...offered.filter(own), ...offered.filter(maker => !own(maker))];
}
