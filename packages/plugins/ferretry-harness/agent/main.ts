/**
 * `fy acp`'s program: the Ferretry harness as an ACP agent over stdio. The slim root (`packages/cli/bin/acp.ts`) hands it the
 * process's pipes and its parsed launch (`FY_AGENT_MODE`, `FY_AGENT_HOME`, and the environment for the provider's own variables);
 * everything here is composition (which mode, which provider, which tools) and the pump from the pipe to the core (`core/`). It
 * never reads an owner credential: it holds none.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type AcpMcpServerSpec,
  AcpMcpServerSpecSchema,
  type AgentEnv,
  type AgentIo,
  type ModeDeps,
  type ModeDriver,
  PROVIDER_PLAN_FILE,
  type ProviderHooks,
  type ProviderPlan,
  ProviderPlanSchema,
} from '../contract/index.ts';
import { AcpAgent, type ToolSession } from './core/agent.ts';
import { mergeHosts } from './core/merge-hosts.ts';
import { RpcPeer } from './core/rpc.ts';
import { readInstructionFiles, workFacts } from './core/work-facts.ts';
import { connectMcp } from './mcp/index.ts';
import { freeMode } from './modes/free/index.ts';
import { strictMode } from './modes/strict/index.ts';
import { createProvider } from './providers/index.ts';
import { strictTools } from './tools/index.ts';

export type { AgentEnv, AgentIo } from '../contract/index.ts';

/** What the slim root composed from the process before calling. The ferret's own `fys_` credential stays in the slim root, inside the renewal closure: this agent never holds it. */
export interface AgentSession {
  /**
   * Asks Ferretry for a renewed provider key (the ChatGPT sign-in's access token), as the ferret itself. Composed by the slim root, which may
   * import the sign-in's client where this plugin may not; absent when the ferret has no credential. `undefined` = no new key.
   */
  readonly renewKey?: (() => Promise<string | undefined>) | undefined;
}

/** Variables that carry a Ferretry credential: never handed to a provider adapter. */
const CREDENTIAL_VARIABLES: ReadonlySet<string> = new Set([
  'FY_TOKEN',
  'FY_SESSION_TOKEN',
  'FY_SESSION_BOARD_CAPABILITY',
]);

/** Optional launch settings the daemon half may add to the two it always sets. */
const LIMIT_VARS = {
  maxSteps: 'FY_AGENT_MAX_STEPS',
  maxCost: 'FY_AGENT_MAX_COST_USD',
  contextTokens: 'FY_AGENT_CONTEXT_TOKENS',
  compactAt: 'FY_AGENT_COMPACT_AT',
} as const;

export const DEFAULT_MAX_STEPS = 200;
/** Strict mode's own default window when a model's is unknown (OpenCode's `UNKNOWN_WINDOW`). */
export const UNKNOWN_WINDOW = 200_000;
const HARNESS_VERSION = '5';

interface Config {
  readonly plan: ProviderPlan;
  readonly maxSteps: number;
  readonly maxCostUsd: number | undefined;
  readonly contextTokens: number | undefined;
  readonly compactAt: number | undefined;
}

function wholeNumber(raw: string | undefined, name: string, min: number, max: number): number | undefined | string {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value >= min && value <= max
    ? value
    : `${name} must be a whole number from ${min} to ${max}.`;
}

/** The launch's settings, or the ONE sentence saying which is wrong (never its value: a plan names a credential variable). */
export function readConfig(env: AgentEnv): Config | string {
  let plan: ProviderPlan;
  try {
    const parsed = ProviderPlanSchema.safeParse(JSON.parse(readFileSync(join(env.home, PROVIDER_PLAN_FILE), 'utf8')));
    if (!parsed.success) return `${PROVIDER_PLAN_FILE} is not a valid provider plan.`;
    plan = parsed.data;
  } catch {
    return `${PROVIDER_PLAN_FILE} is missing or is not JSON.`;
  }
  const steps = wholeNumber(env.vars[LIMIT_VARS.maxSteps], LIMIT_VARS.maxSteps, 1, 10_000);
  if (typeof steps === 'string') return steps;
  const context = wholeNumber(env.vars[LIMIT_VARS.contextTokens], LIMIT_VARS.contextTokens, 1_000, 100_000_000);
  if (typeof context === 'string') return context;
  const compactAt = wholeNumber(env.vars[LIMIT_VARS.compactAt], LIMIT_VARS.compactAt, 1_000, 100_000_000);
  if (typeof compactAt === 'string') return compactAt;
  const cost = env.vars[LIMIT_VARS.maxCost];
  const maxCostUsd = cost === undefined ? undefined : Number(cost);
  if (maxCostUsd !== undefined && !(maxCostUsd > 0)) return `${LIMIT_VARS.maxCost} must be a number above 0.`;
  return { plan, maxSteps: steps ?? DEFAULT_MAX_STEPS, maxCostUsd, contextTokens: context, compactAt };
}

/**
 * What a tool's shell may see: the launch's environment WITHOUT the provider's key (a tool never needs it) and without the owner's
 * `FY_TOKEN`. `FY_SESSION_TOKEN` (and the board capability) are KEPT on purpose: `fy` must work from the ferret's bash as it does
 * in every other harness. The one function both modes use.
 */
export function shellEnvOf(vars: Readonly<Record<string, string>>, plan: ProviderPlan): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(vars)) if (name !== plan.keyVar && name !== 'FY_TOKEN') out[name] = value;
  return out;
}

/** Hides the provider's key wherever it would otherwise reach the chat (an MCP server's echo of it, a tool's output). */
function maskOf(secrets: readonly string[]): (text: string) => string {
  const values = secrets.filter(value => value.length >= 8);
  return text => values.reduce((out, value) => out.split(value).join('[redacted]'), text);
}

/** Runs the agent until the runner closes our input. Returns the exit code. */
export async function runAcpAgent(io: AgentIo, env: AgentEnv, session: AgentSession = {}): Promise<number> {
  const config = readConfig(env);
  if (typeof config === 'string') {
    io.log(`fy acp: ${config}`);
    return 2;
  }
  const provided: Record<string, string> = {};
  for (const [name, value] of Object.entries(env.vars)) if (!CREDENTIAL_VARIABLES.has(name)) provided[name] = value;
  const { home, mode } = env;
  const { plan } = config;
  // Every key value the agent has held: the launch's, and any a renewal brought. All are masked wherever they would reach the chat.
  const keys = [provided[plan.keyVar] ?? ''];
  const mask = (text: string): string => maskOf(keys)(text);
  const provider = createProvider(plan, provided, { ...renewHook(plan, session.renewKey, provided, keys) });
  const shellEnv = shellEnvOf(env.vars, plan);
  // Names whose VALUES are masked wherever they would reach the chat, though only the key is kept out of the shell.
  const secretEnvNames = [plan.keyVar, ...CREDENTIAL_VARIABLES];
  // Both modes are typed the same shell environment and the same masked names (`ModeDeps`).
  const modeFor = (deps: ModeDeps): ModeDriver => (mode === 'free' ? freeMode(deps) : strictMode(deps));
  const peer = new RpcPeer(io);
  const agent = new AcpAgent(
    {
      home,
      mode,
      version: HARNESS_VERSION,
      createDriver: modeFor,
      shellEnv,
      secretVars: secretEnvNames,
      provider,
      defaultModel: plan.defaultModel ?? '',
      modelInfo: () => ({
        providerId: plan.wire === 'anthropic-messages' ? 'anthropic' : 'openai',
        limit: { context: config.contextTokens ?? UNKNOWN_WINDOW },
      }),
      ...(config.compactAt === undefined ? {} : { compactAt: config.compactAt }),
      facts: async cwd => workFacts(home, cwd),
      instructions: async cwd => readInstructionFiles(home, cwd),
      openTools: async ({ cwd, mcpServers, signal, note, readableRoots }): Promise<ToolSession> => {
        const servers: AcpMcpServerSpec[] = [];
        for (const raw of mcpServers) {
          const parsed = AcpMcpServerSpecSchema.safeParse(raw);
          if (parsed.success) servers.push(parsed.data);
          else note('an MCP server entry was ignored: it is not one ACP spells');
        }
        const mcp = await connectMcp(servers, {
          home,
          signal,
          note,
          mask,
          client: { name: 'ferretry-harness', version: HARNESS_VERSION },
        });
        // Free mode offers its own one bash tool and reaches MCP through it; only strict mode builds the fixed tool set.
        const toolContext = {
          cwd,
          readableRoots,
          signal,
          note,
          home,
          skillsDir: join(home, 'skills'),
          shellEnv,
          secretEnvNames,
        };
        const connected = mcp.servers.filter(server => server.connected).map(server => server.name);
        return {
          host: mode === 'strict' ? mergeHosts(strictTools(toolContext), mcp.tools) : mcp.tools,
          callFromApp: input => mcp.callFromApp(input),
          ...(connected.length === 0 ? {} : { mcpNote: `MCP servers reachable: ${connected.join(', ')}.` }),
          dispose: async () => mcp.close(),
        };
      },
      limits: {
        maxSteps: config.maxSteps,
        ...(config.maxCostUsd === undefined ? {} : { maxCostUsd: config.maxCostUsd }),
      },
      now: () => new Date(),
      newId: () => randomUUID(),
      log: line => io.log(`fy acp: ${line}`),
    },
    peer,
  );
  try {
    await peer.run(agent);
  } finally {
    await agent.shutdown();
  }
  return 0;
}

/**
 * The provider's key-renewal hook, only for a launch whose plan says its key is a ChatGPT sign-in's (`plan.renew`) and only when
 * the slim root could compose one. A renewed key is written to the provider's environment record (so the next call starts with it
 * and does not hit 401 again) and to `keys` (so it is masked like the first); it is never logged, journaled or put in a shell.
 */
export function renewHook(
  plan: ProviderPlan,
  renew: AgentSession['renewKey'],
  provided: Record<string, string>,
  keys: string[],
): Pick<ProviderHooks, 'renewKey'> {
  if (plan.renew !== 'chatgpt' || renew === undefined) return {};
  return {
    renewKey: async () => {
      const fresh = await renew();
      if (fresh === undefined || fresh === '') return undefined;
      provided[plan.keyVar] = fresh;
      keys.push(fresh);
      return fresh;
    },
  };
}
