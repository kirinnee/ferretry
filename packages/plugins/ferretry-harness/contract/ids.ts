import { defineConfig, defineState, type Loosens, policyRef } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** The plugin's id: the one id allowed to take both harness keys below (`HARNESS_PLUGIN_IDS`). */
export const FERRETRY_HARNESS = 'ferretry-harness';

/**
 * The two harness keys this plugin provides. `free` is the Freehand port (a short runtime description, ONE bash tool, the model
 * manages its own context); `strict` is the OpenCode port (a fixed tool set, a full system prompt, reminders, auto-compaction).
 */
export const HARNESS_KEYS = { free: 'ferretry-free', strict: 'ferretry-strict' } as const;
export type HarnessKeyName = (typeof HARNESS_KEYS)[keyof typeof HARNESS_KEYS];
export type AgentMode = 'free' | 'strict';
export const AGENT_MODES: readonly AgentMode[] = ['free', 'strict'];
export const AgentModeSchema = z.enum(['free', 'strict']);
/** The harness key a mode runs under, and back. */
export const keyOfMode = (mode: AgentMode): HarnessKeyName => HARNESS_KEYS[mode];
export const modeOfKey = (key: string): AgentMode | undefined =>
  key === HARNESS_KEYS.free ? 'free' : key === HARNESS_KEYS.strict ? 'strict' : undefined;

/**
 * The variables the daemon's command sets after `env` for the agent child (the runner accepts only names a harness registered:
 * neither is a forbidden name). `fy acp` reads them and nothing else about the launch comes through the environment but the
 * login's own provider variables, which the Vault puts in the child's environment by NAME (`ProviderPlan`).
 */
export const AGENT_ENV = {
  mode: 'FY_AGENT_MODE',
  home: 'FY_AGENT_HOME',
  /**
   * The ferret's OWN hand-off folders (`LaunchSpec.readable`: its turns, its queued messages, its attachments), absolute, joined by `:`.
   * The agent may read them and never write them. Absent: there are none.
   */
  readable: 'FY_AGENT_READABLE',
  /** The Ferretry home this ferret belongs to: where the client in its shell finds its own daemon, and no other one on the machine. */
  stateHome: 'FY_HOME',
} as const;

/** The ferret's own folder for things thrown away, below its private home: its `TMPDIR`. */
export const OWN_SCRATCH = 'tmp';

/** The `_meta` namespace every Ferretry extension to ACP lives in. */
export const META_NS = 'ferretry.dev';

/**
 * The largest MCP App HTML the agent stores and the daemon serves. The ACP runner's contract bounds the same fact
 * (`MAX_APP_RESOURCE_BYTES`) for the `app` record it keeps; a plugin contract may not import another's, so a unit test pins the two equal.
 */
export const MAX_APP_BYTES = 2 * 1024 * 1024;
/** Spec limits on an app-initiated `tools/call` (MCP Apps `2026-01-26`): its deadline, and the most of one result kept. */
export const APP_CALL_TIMEOUT_MS = 30_000;
/**
 * How long the daemon waits for the agent to answer one `_ferretry/app_call` (the whole request: the ferret's ask for the person, then the
 * tool call). 120 s is the runner's own cap for an extension request, so this is as long as the runner allows: under `ask` a person needs
 * time to read the card, and a deadline shorter than that told the app "failed" for a call the person then allowed and that ran anyway.
 */
export const APP_CALL_DEADLINE_MS = 120_000;
/** The agent ends its own work this long BEFORE the daemon's deadline, so the answer (a refusal) is on the wire before the daemon gives up. */
export const APP_CALL_MARGIN_MS = 5_000;
/**
 * Half the ACP runner's 8 MiB line cap (`MAX_LINE_BYTES`), so a result and its framing (JSON-RPC envelope, JSON escaping of quotes and control
 * characters, which grow the bytes) still fit one line; the spec asks for no particular size.
 */
export const MAX_APP_CALL_BYTES = 4 * 1024 * 1024;
/** The extension method the runner uses to ask the agent for an app-initiated call the person approved. */
export const APP_CALL_METHOD = '_ferretry/app_call';

/** Subfolders of `FY_AGENT_HOME` (a ferret's own home): what the agent writes, and where. Never a path outside it. */
export const HOME_LAYOUT = {
  /** `sessions/<id>/journal.jsonl`, the append-only journal of what HAPPENED. */
  sessions: 'sessions',
  journal: 'journal.jsonl',
  /** Content-addressed MCP App HTML: `apps/<sha256>.html`. */
  apps: 'apps',
} as const;

/**
 * Models Ferretry names "strong" for free mode (one bash tool, no scaffolding): onboarding defaults a runtime to strict unless the
 * login's chosen model matches one of these, and then creates both. Matched against the model id as the login lists it, case
 * folded, by `isStrongModel`. A guess (PLAN §1.8, G), so it is one list a benchmark can change.
 */
export const STRONG_MODELS: readonly RegExp[] = [
  /claude-(opus|sonnet)-(4-[5-9]|[5-9](-\d+)?)/iu,
  /claude-(opus|sonnet)-4\.[5-9]/iu,
  /\bgpt-5(\.\d+)?/iu,
  /deepseek-v4-pro/iu,
  /\bglm-5(\.\d+)?/iu,
  /\bkimi-k3/iu,
];
export const isStrongModel = (model: string): boolean => STRONG_MODELS.some(pattern => pattern.test(model));

/** The one sentence a Claude Pro or Max sign-in is refused with (`Harness.subscriptionRefusal`: the Vault refuses the launch). */
export const SUBSCRIPTION_REFUSAL =
  "Claude Pro and Max sign-ins only work in Claude Code (Anthropic's terms); pick an API key or another login.";

/** The login kinds this harness spends: API keys, proxies and endpoints. */
export const ACCEPTED_LOGINS = ['api-key', 'proxy', 'endpoint'] as const;

/** Audit kind the app-call route records, by name only (the arguments and the result never reach the log). */
export const APP_CALL_AUDIT_KIND = 'ferretry-harness.app-called';
export const FERRETRY_APP_CALLED_AUDIT = policyRef('audit', APP_CALL_AUDIT_KIND);

/**
 * `FY_AGENT_HOME/provider-plan.json`: the daemon writes a `ProviderPlan` here at every launch (variable NAMES only, never a value)
 * and the agent reads it; a plan is the one way the agent learns which wire a login speaks.
 */
export const PROVIDER_PLAN_FILE = 'provider-plan.json';

// ─── the plugin's one settings file ───────────────────────────────────────────────────────────────────────────────

/** How a ferret's questions are met: a person is asked every time, only for what looks risky (`auto`), or never (`allow-once`). */
const ASK_MODES = ['ask', 'auto', 'allow-once'] as const;
export type AskMode = (typeof ASK_MODES)[number];

export const HarnessConfigSchema = z.strictObject({
  /** After a daemon restart cut a turn, send one fixed "continue from where you were cut off" prompt. */
  resumeCutTurn: z.enum(['auto', 'always', 'never']).default('auto'),
  /**
   * One word for both, or a word for each: `{ free: allow-once, strict: auto }`. `ask` asks a person every time, `auto` only for what looks
   * risky (`contract/auto.ts`), `allow-once` never. Nothing said, or `default`: strict is on `auto`, free never asks (Freehand has no
   * permission layer).
   */
  permissions: z.union([
    z.enum(['default', ...ASK_MODES]).default('default'),
    z.strictObject({ free: z.enum(ASK_MODES).optional(), strict: z.enum(ASK_MODES).optional() }),
  ]),
  /** Whether a tool result's MCP App is drawn in the chat (Settings › MCP: "Show interactive apps"). Off shows the text only. */
  showApps: z.boolean().default(true),
});
export type HarnessConfig = z.output<typeof HarnessConfigSchema>;

const UNSAID: Readonly<Record<AgentMode, AskMode>> = { free: 'allow-once', strict: 'auto' };
/** What a settings file means for one of the two, whichever way it is written. */
export function askModeOf(config: Pick<Partial<HarnessConfig>, 'permissions'> | undefined, mode: AgentMode): AskMode {
  const said = config?.permissions ?? 'default';
  if (typeof said === 'object') return said[mode] ?? UNSAID[mode];
  return said === 'default' ? UNSAID[mode] : said;
}

const NAMES: Readonly<Record<AgentMode, string>> = { free: 'Ferretry Free', strict: 'Ferretry Strict' };
/** Counted by what the file means for each of the two, never by how it is written. */
const loosens: Loosens<HarnessConfig> = (before, after) =>
  AGENT_MODES.flatMap(mode => {
    const now = askModeOf(after, mode);
    if (ASK_MODES.indexOf(now) <= ASK_MODES.indexOf(askModeOf(before, mode))) return [];
    return [
      now === 'auto'
        ? `${NAMES[mode]} ferrets now ask only for what looks risky`
        : `${NAMES[mode]} ferrets now run every tool without asking`,
    ];
  });
export const FERRETRY_HARNESS_CONFIG = defineConfig({
  file: 'harness-ferretry.yaml',
  schema: HarnessConfigSchema,
  axis: 'configure',
  loosens,
});
export const FERRETRY_HARNESS_HOMES = defineState({
  name: 'agentHomes',
  path: 'agent-homes/*',
  store: 'opaque',
  format: 1,
});
