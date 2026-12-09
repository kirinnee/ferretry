// Written for Ferretry. Upstream hands bash the whole environment (runtime/shellenv.py filters it by an optional policy); Ferretry also keeps the provider's credential out of it, because `env` is one command away for the model and its output goes to the chat.

export interface ChildEnvOptions {
  /** Variables the command must not see: the provider's key and base-url names, and the daemon token. */
  readonly remove: readonly string[];
  /** A directory put first on PATH (the one holding `fy-mcp`). */
  readonly pathPrefix?: string;
  readonly set?: Readonly<Record<string, string>>;
}

/** The environment of one bash command: the agent's own, minus what must not reach the model, plus what the tools need. */
export function childEnvironment(
  base: Readonly<Record<string, string | undefined>>,
  o: ChildEnvOptions,
): Record<string, string> {
  const drop = new Set(['FY_TOKEN', ...o.remove]);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !drop.has(k)) out[k] = v;
  if (o.pathPrefix) out.PATH = out.PATH ? `${o.pathPrefix}:${out.PATH}` : o.pathPrefix;
  return { ...out, ...(o.set ?? {}) };
}
