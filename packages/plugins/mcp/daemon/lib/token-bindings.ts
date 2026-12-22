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

/**
 * What a running launch keeps for its whole life: the ferret, its harness and its folder. The runtime is left out on purpose:
 * a runtime rename rewrites it on RUNNING ferrets with no relaunch, and a move to another runtime is a relaunch that saves its
 * own newer row.
 */
export const tokenBindingSubject = (subject: McpLaunchSubject): string =>
  credentialDigest(JSON.stringify([subject.ferret, subject.harness, subject.folder]));

/** The newest failed save of a ferret: launches other than the one that was running then may not use rows saved before it. */
interface FailedSave {
  /** The launch that was running when the save failed. */
  readonly previous: string | undefined;
  /** What that launch may still use: every row (it had no earlier fence), or only these. */
  readonly keeps: ReadonlySet<string> | 'all';
  /** Rows saved after the failure: the only ones that may answer for a launch that followed it. */
  readonly after: ReadonlySet<string>;
}

/** The current authoritative launch selects preparation evidence. Reading never writes or replays a grant commit. */
export class TokenLaunchBindings {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly failed = new Map<string, FailedSave>();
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
        // Saved order, never the clock: keep the row that answers for the running launch and every row saved after it.
        const evidence = file.evidence.filter((saved, index) => {
          const current = running.find(launch => launch.id === saved.ferret);
          if (current === undefined) return false;
          const answer = this.answer(file.evidence, current);
          return answer === undefined
            ? current.launchedAt === undefined || saved.at > current.launchedAt
            : index >= file.evidence.indexOf(answer);
        });
        const next = [...evidence, row];
        await this.state.write({ format: 2, evidence: next });
        const failed = this.failed.get(row.ferret);
        const kept = (attempts: Iterable<string>): Set<string> =>
          new Set([...attempts].filter(attempt => next.some(saved => saved.attempt === attempt)));
        if (failed !== undefined)
          this.failed.set(row.ferret, {
            previous: failed.previous,
            keeps: failed.keeps === 'all' ? 'all' : kept(failed.keeps),
            after: kept([...failed.after, row.attempt]),
          });
      } catch (error) {
        // A new failure starts its own fence: its `after` is empty again, and the launch running now keeps exactly what
        // it was allowed before (everything without an earlier fence; the same set while it is still the same launch;
        // otherwise only the rows saved after the earlier failure).
        const failed = this.failed.get(row.ferret);
        this.failed.set(row.ferret, {
          previous: row.previous,
          keeps: failed === undefined ? 'all' : failed.previous === row.previous ? failed.keeps : failed.after,
          after: new Set(),
        });
        throw error;
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async committed(current: WrapperLaunch | undefined): Promise<ReadonlyMap<string, SecretName>> {
    if (current === undefined) return new Map();
    const row = this.answer((await this.state.read()).evidence, current);
    const failed = this.failed.get(current.id);
    // A failed save fences only the launches that followed it; the launch that was running keeps its own row, and a row
    // saved after the failure answers for what came later. Order and launch identity decide this, never the clock.
    if (row === undefined || (failed !== undefined && !this.allowed(failed, current, row))) return new Map();
    return new Map(Object.entries(row.bindings));
  }

  private allowed(failed: FailedSave, current: WrapperLaunch, row: McpTokenBindingEvidence): boolean {
    if (current.launchId !== failed.previous) return failed.after.has(row.attempt);
    return failed.keeps === 'all' || failed.keeps.has(row.attempt);
  }

  private answer(
    rows: readonly McpTokenBindingEvidence[],
    current: WrapperLaunch,
  ): McpTokenBindingEvidence | undefined {
    const { subject, launchId, launchedAt } = current;
    if (subject === undefined || launchId === undefined || launchedAt === undefined) return undefined;
    // The LAST SAVED match (saves are serialized per ferret); `previous` keeps an unfinished newer preparation from winning.
    return rows
      .filter(
        row =>
          row.ferret === current.id &&
          row.subject === tokenBindingSubject(subject) &&
          row.at <= launchedAt &&
          launchedAt - row.at <= MCP_WRAPPER_ATTEMPT_MAX_MS &&
          row.previous !== launchId,
      )
      .pop();
  }
}
