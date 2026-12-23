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
  /** The ferret's own hand-off folders, absolute: read, never written. */
  readonly readable: readonly string[];
  /** The whole environment, for the provider's own variables (by the names a `ProviderPlan` gives) and nothing else. */
  readonly vars: Readonly<Record<string, string>>;
}

const AgentEnvVarsSchema = z.object({
  [AGENT_ENV.mode]: AgentModeSchema,
  [AGENT_ENV.home]: z.string().min(1).startsWith('/'),
  [AGENT_ENV.readable]: z
    .string()
    .optional()
    .transform(joined => (joined === undefined || joined === '' ? [] : joined.split(':')))
    .pipe(z.array(z.string().startsWith('/'))),
});

/** Reads the launch (`AGENT_ENV`) from an environment: a sentence on failure, never a thrown error. */
export function parseAgentEnv(
  vars: Readonly<Record<string, string | undefined>>,
): { readonly ok: true; readonly env: AgentEnv } | { readonly ok: false; readonly reason: string } {
  const parsed = AgentEnvVarsSchema.safeParse(vars);
  if (!parsed.success)
    return {
      ok: false,
      reason: `${AGENT_ENV.mode} must be free or strict, ${AGENT_ENV.home} an absolute folder and ${AGENT_ENV.readable} absolute folders`,
    };
  const clean = Object.fromEntries(
    Object.entries(vars).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  return {
    ok: true,
    env: {
      mode: parsed.data[AGENT_ENV.mode],
      home: parsed.data[AGENT_ENV.home],
      readable: parsed.data[AGENT_ENV.readable],
      vars: clean,
    },
  };
}
