/**
 * THE RULES OF THE MAKERS' CODING PLANS, decided here and nowhere else (Kirin, 27 Dec 2026): a plan sold for a list of tools
 * is not offered for the others, and Ferretry does not stop anybody — it SAYS, in one plain line, that the maker may block the
 * account when the plan is used somewhere that is not on its list. Nothing is asked and nothing is refused; the pages only draw it.
 *
 *   - Z.ai's GLM Coding Plan: https://docs.z.ai/devpack/usage-policy.md ("may only be used within officially supported tools";
 *     more than three violations may ban the account). On its list here: Claude Code, Codex, OpenCode.
 *   - Alibaba's Qwen Coding Plan: https://www.alibabacloud.com/help/en/model-studio/coding-plan. On its list here: Claude Code, OpenCode.
 *
 * It is said for a login made from the plan's preset AND still at the plan's address (a key paid by use, an own address or any
 * other maker gets no line), and only for the agents that are not on the list: GitHub Copilot and the two built-in agents.
 * Pure: a login's facts and an agent's key in, a sentence or nothing out.
 */

/** The agents no maker's plan lists: the warning is for these and for no other. */
const UNLISTED_AGENTS: ReadonlySet<string> = new Set(['copilot', 'ferretry-free', 'ferretry-strict']);

/** The plans: the preset that makes the login, where the plan's own address is, and the one line. */
const PLANS: readonly {
  readonly preset: string;
  readonly atPlanAddress: (address: URL) => boolean;
  readonly sentence: string;
}[] = [
  {
    preset: 'zai-glm',
    // The coding plan's endpoints (`/api/anthropic`, `/api/coding/paas/v4`); the pay-by-use one is `/api/paas/v4`.
    atPlanAddress: address =>
      address.hostname === 'api.z.ai' && /^\/api\/(?:anthropic|coding)(?:\/|$)/u.test(address.pathname),
    sentence:
      'Z.ai allows this plan only in Claude Code, Codex, OpenCode and other tools on its list. Used here, Z.ai may block your account.',
  },
  {
    preset: 'qwen-coding-plan',
    // The Coding Plan's hosts; a Token Plan or pay-as-you-go key uses another base URL.
    atPlanAddress: address =>
      address.hostname === 'coding.dashscope.aliyuncs.com' || address.hostname === 'coding-intl.dashscope.aliyuncs.com',
    sentence:
      'Alibaba allows this plan only in Claude Code, OpenCode and other coding tools on its list. Used here, Alibaba may block your key.',
  },
];

/** What a login tells about itself that these rules read: the preset it was made from, and its Anthropic address when it holds one as plain text. */
export interface PlanLoginFacts {
  readonly environment?:
    | {
        readonly preset?: { readonly id: string } | undefined;
        readonly variables: readonly { readonly name: string; readonly kind: string; readonly value?: string }[];
      }
    | undefined;
}

const addressOf = (login: PlanLoginFacts): URL | undefined => {
  const variable = login.environment?.variables.find(
    each => each.name === 'ANTHROPIC_BASE_URL' && each.kind === 'plain',
  );
  try {
    return variable?.value === undefined ? undefined : new URL(variable.value);
  } catch {
    return undefined;
  }
};

/** The one line to say when `login` is used with `agent`, or nothing. */
export function planWarning(login: PlanLoginFacts, agent: string): string | undefined {
  if (!UNLISTED_AGENTS.has(agent)) return undefined;
  const plan = PLANS.find(each => each.preset === login.environment?.preset?.id);
  if (plan === undefined) return undefined;
  const address = addressOf(login);
  return address !== undefined && plan.atPlanAddress(address) ? plan.sentence : undefined;
}

/** The line for each of these agents that has one: what a page that lists agents under an account draws. */
export function planWarnings(login: PlanLoginFacts, agents: readonly string[]): Readonly<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const agent of agents) {
    const line = planWarning(login, agent);
    if (line !== undefined) found[agent] = line;
  }
  return found;
}
