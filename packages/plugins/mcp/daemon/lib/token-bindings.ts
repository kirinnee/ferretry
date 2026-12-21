import type { LaunchPart } from '@ferretry/core-ferrets/contract';
import { optionalSecretReferenceOf, type SecretName } from '@ferretry/core-vault/contract';
import { MCP_TOKEN_VARIABLE_PATTERN } from '../../contract/index.ts';
import type { McpTokenBindingsFile } from '../../contract/token-bindings.ts';
import type { WrapperLaunch } from './wrapper/launch.ts';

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

type Candidate = { readonly attempt: string; readonly bindings: Readonly<Record<string, SecretName>> };
type Promotion = Candidate & { readonly launchId: string };

/** Candidates grant nothing. A coordinator-proved receipt is retained independently until publishing its bindings succeeds. */
export class TokenLaunchBindings {
  private readonly pending = new Map<string, Candidate>();
  private readonly promoting = new Map<string, Promotion>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly state: {
      read(): Promise<McpTokenBindingsFile>;
      write(file: McpTokenBindingsFile): Promise<void>;
    },
  ) {}

  prepared(
    ferret: string,
    bindings: ReadonlyMap<string, SecretName>,
    attempt: string | undefined,
    durable = false,
  ): void | Promise<void> {
    if (attempt === undefined) return;
    const candidate = { attempt, bindings: Object.fromEntries(bindings) };
    this.pending.set(ferret, candidate);
    if (!durable) return;
    return this.serial(async () => {
      const file = await this.state.read();
      await this.state.write({ ...file, pending: { ...file.pending, [ferret]: candidate } });
    });
  }

  commit(ferret: string, attempt: string, launchId: string): Promise<boolean> {
    return this.serial(async () => {
      const file = await this.state.read();
      const proved = this.promoting.get(ferret) ?? file.promotions?.[ferret];
      const memory = this.pending.get(ferret);
      const candidate = memory?.attempt === attempt ? memory : file.pending?.[ferret];
      const pending = proved?.attempt === attempt ? proved : candidate;
      if (pending?.attempt !== attempt || ('launchId' in pending && pending.launchId !== launchId)) return false;
      const promotion = { ...pending, launchId };
      this.promoting.set(ferret, promotion);
      // No later preparation can overwrite this proved receipt. Persist it before publishing helper access.
      const staged = { ...file, promotions: { ...file.promotions, [ferret]: promotion } };
      await this.state.write(staged);
      const { [ferret]: _promotion, ...promotions } = staged.promotions;
      const remaining = { ...file.pending };
      if (remaining[ferret]?.attempt === attempt) delete remaining[ferret];
      await this.state.write({
        ...staged,
        launches: { ...file.launches, [ferret]: { launchId, bindings: pending.bindings } },
        pending: remaining,
        promotions,
      });
      if (this.pending.get(ferret)?.attempt === attempt) this.pending.delete(ferret);
      if (this.promoting.get(ferret) === promotion) this.promoting.delete(ferret);
      return true;
    });
  }

  /** Unknown or different receipts authorize nothing after restart. */
  async recover(launch: WrapperLaunch): Promise<void> {
    const saved = (await this.state.read()).promotions?.[launch.id];
    if (saved === undefined || launch.launchId !== saved.launchId) return;
    await this.commit(launch.id, saved.attempt, launch.launchId);
  }

  stopped(ferret: string): Promise<void> {
    this.pending.delete(ferret);
    this.promoting.delete(ferret);
    return this.serial(async () => {
      const file = await this.state.read();
      const pending = { ...file.pending };
      const promotions = { ...file.promotions };
      delete pending[ferret];
      delete promotions[ferret];
      await this.state.write({ ...file, pending, promotions });
    });
  }

  async committed(ferret: string, launchId: string | undefined): Promise<ReadonlyMap<string, SecretName>> {
    if (launchId === undefined) return new Map();
    const entry = (await this.state.read()).launches[ferret];
    return entry?.launchId === launchId ? new Map(Object.entries(entry.bindings)) : new Map();
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run);
    this.queue = next.catch(() => undefined);
    return next;
  }
}
