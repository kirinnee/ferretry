import { z } from 'zod';
import { AGENT_ENV, type AgentMode, AgentModeSchema } from './ids.ts';

/** What `fy acp` hands the agent: the process's stdio as lines, and nothing that could reach a daemon credential. */
export interface AgentIo {
  /** The lines the runner wrote to stdin, one JSON-RPC frame each, without the newline. Ends at EOF. */
  readonly lines: AsyncIterable<string>;
  /** Writes one JSON-RPC frame (no newline) to stdout. */
  write(line: string): void | Promise<void>;
  /** A diagnostic line to stderr. Never a credential, a prompt or a tool's output. */
  log(line: string): void;
}

/** The launch as the agent reads it from its environment. */
export interface AgentEnv {
  readonly mode: AgentMode;
  /** An absolute folder. */
  readonly home: string;
  /** The whole environment, for the provider's own variables (by the names a `ProviderPlan` gives) and nothing else. */
  readonly vars: Readonly<Record<string, string>>;
}

const AgentEnvVarsSchema = z.object({
  [AGENT_ENV.mode]: AgentModeSchema,
  [AGENT_ENV.home]: z.string().min(1).startsWith('/'),
});

/** Reads `FY_AGENT_MODE` and `FY_AGENT_HOME` from an environment: a sentence on failure, never a thrown error. */
export function parseAgentEnv(
  vars: Readonly<Record<string, string | undefined>>,
): { readonly ok: true; readonly env: AgentEnv } | { readonly ok: false; readonly reason: string } {
  const parsed = AgentEnvVarsSchema.safeParse(vars);
  if (!parsed.success)
    return {
      ok: false,
      reason: `${AGENT_ENV.mode} must be free or strict and ${AGENT_ENV.home} an absolute folder`,
    };
  const clean = Object.fromEntries(
    Object.entries(vars).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  return { ok: true, env: { mode: parsed.data[AGENT_ENV.mode], home: parsed.data[AGENT_ENV.home], vars: clean } };
}
