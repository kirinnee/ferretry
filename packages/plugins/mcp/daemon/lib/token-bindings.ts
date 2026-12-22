import type { LaunchPart } from '@ferretry/core-ferrets/contract';
import { optionalSecretReferenceOf, type SecretName } from '@ferretry/core-vault/contract';
import { MCP_TOKEN_VARIABLE_PATTERN, MCP_WRAPPER_ATTEMPT_MAX_MS } from '../../contract/index.ts';
import type { McpTokenBindingEvidence, McpTokenBindingsFile } from '../../contract/token-bindings.ts';
import type { WrapperLaunch } from './wrapper/launch.ts';
import type { McpLaunchSubject } from './launch-parts.ts';
import { credentialDigest } from './wrapper/digest.ts';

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

export const tokenBindingSubject = (subject: McpLaunchSubject): string =>
  credentialDigest(JSON.stringify([subject.ferret, subject.harness, subject.runtime, subject.folder]));

/** The current authoritative launch selects preparation evidence. Reading never writes or replays a grant commit. */
export class TokenLaunchBindings {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly failedAt = new Map<string, number>();
  constructor(
    private readonly state: {
      read(): Promise<McpTokenBindingsFile>;
      write(file: McpTokenBindingsFile): Promise<void>;
    },
  ) {}

  /** The only write: a completed preparation, with pruning against the authoritative current launches. */
  prepared(row: McpTokenBindingEvidence, running: readonly WrapperLaunch[]): Promise<void> {
    const run = this.queue.then(async () => {
      try {
        const file = await this.state.read();
        if (Object.keys(row.bindings).length === 0 && !file.evidence.some(saved => saved.ferret === row.ferret)) return;
        const evidence = file.evidence.filter(saved => {
          const current = running.find(launch => launch.id === saved.ferret);
          if (current === undefined) return false;
          const answer = this.answer(file.evidence, current);
          return answer === undefined
            ? current.launchedAt === undefined || saved.at > current.launchedAt
            : saved === answer || saved.at >= answer.at;
        });
        await this.state.write({ format: 2, evidence: [...evidence, row] });
      } catch (error) {
        this.failedAt.set(row.ferret, row.at);
        throw error;
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async committed(current: WrapperLaunch | undefined): Promise<ReadonlyMap<string, SecretName>> {
    if (current === undefined) return new Map();
    const row = this.answer((await this.state.read()).evidence, current);
    const failed = this.failedAt.get(current.id);
    // A failed save fences only launches that began after that preparation; the still-running launch keeps its own row.
    if (row === undefined || (failed !== undefined && row.at <= failed && (current.launchedAt ?? 0) >= failed))
      return new Map();
    return new Map(Object.entries(row.bindings));
  }

  private answer(
    rows: readonly McpTokenBindingEvidence[],
    current: WrapperLaunch,
  ): McpTokenBindingEvidence | undefined {
    const { subject, launchId, launchedAt } = current;
    if (subject === undefined || launchId === undefined || launchedAt === undefined) return undefined;
    return rows
      .filter(
        row =>
          row.ferret === current.id &&
          row.subject === tokenBindingSubject(subject) &&
          row.at <= launchedAt &&
          launchedAt - row.at <= MCP_WRAPPER_ATTEMPT_MAX_MS &&
          row.previous !== launchId,
      )
      .reduce<McpTokenBindingEvidence | undefined>(
        (newest, row) => (newest === undefined || row.at >= newest.at ? row : newest),
        undefined,
      );
  }
}
