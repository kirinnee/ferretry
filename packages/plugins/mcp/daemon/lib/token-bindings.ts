import type { LaunchPart } from '@ferretry/core-ferrets/contract';
import { optionalSecretReferenceOf, type SecretName } from '@ferretry/core-vault/contract';
import { MCP_TOKEN_VARIABLE_PATTERN } from '../../contract/index.ts';
import type { McpTokenBindingsFile } from '../../contract/token-bindings.ts';

/** Read only the direct-token variables actually emitted in the final launch parts. */
export function tokenBindingsOf(parts: readonly LaunchPart[]): ReadonlyMap<string, SecretName> {
  const bindings = new Map<string, SecretName>();
  for (const part of parts)
    if (part.kind === 'env')
      for (const [variable, reference] of Object.entries(part.env)) {
        const name = optionalSecretReferenceOf(reference);
        if (name !== undefined && MCP_TOKEN_VARIABLE_PATTERN.test(variable)) bindings.set(variable, name);
      }
  return bindings;
}

/** A candidate grants nothing. Only the wrapper launch coordinator's durable commit may publish its bindings. */
export class TokenLaunchBindings {
  private readonly pending = new Map<string, { attempt: string; bindings: ReadonlyMap<string, SecretName> }>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly state: {
      read(): Promise<McpTokenBindingsFile>;
      write(file: McpTokenBindingsFile): Promise<void>;
    },
  ) {}

  prepared(ferret: string, bindings: ReadonlyMap<string, SecretName>, attempt: string | undefined): void {
    if (attempt !== undefined) this.pending.set(ferret, { attempt, bindings: new Map(bindings) });
  }

  commit(ferret: string, attempt: string, launchId: string): Promise<void> {
    const run = this.queue.then(async () => {
      const pending = this.pending.get(ferret);
      if (pending?.attempt !== attempt) return;
      const file = await this.state.read();
      await this.state.write({
        format: 1,
        launches: { ...file.launches, [ferret]: { launchId, bindings: Object.fromEntries(pending.bindings) } },
      });
      if (this.pending.get(ferret) === pending) this.pending.delete(ferret);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async committed(ferret: string, launchId: string | undefined): Promise<ReadonlyMap<string, SecretName>> {
    if (launchId === undefined) return new Map();
    const entry = (await this.state.read()).launches[ferret];
    return entry?.launchId === launchId ? new Map(Object.entries(entry.bindings)) : new Map();
  }
}
