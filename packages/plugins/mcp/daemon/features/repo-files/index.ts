import type { ApiOf, FerretId, KernelPorts } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { FerretsPort } from '@ferretry/core-ferrets/contract';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { maskedText } from '../../masked-text.ts';
import { gitRepoFacts } from '../../adapters/git-repo-facts.ts';
import { AsksRepoFiles } from '../../adapters/repo-files-asks.ts';
import { RootRepoFilesReader } from '../../adapters/repo-files-reader.ts';
import { McpInventoryRefusal } from '../../lib/inventory/service.ts';
import { RepoFilesGate } from '../../lib/repo-files/gate.ts';
import { RepoFiles, type RepoFilesDeps, resumeAnswerOf } from '../../lib/repo-files/service.ts';
import { repoFilesFamilyOfKey } from '../../lib/repo-files/surface.ts';
import type { RepoFilesSubsystem } from '../../routes.ts';

export interface RepoFilesFeatureDeps {
  readonly kernel: Pick<KernelPorts, 'roots' | 'spawn' | 'redaction' | 'clock' | 'log' | 'lifecycle'>;
  readonly ferrets: Pick<ApiOf<typeof FerretsPort>, 'get' | 'resume'>;
  readonly asks: Pick<AsksApiV2, 'raise' | 'close' | 'find' | 'show'> | undefined;
  /** `state/mcp/catalog.json`, changed through the catalog's one write queue. */
  readonly state: RepoFilesDeps['state'];
  readonly orgs: () => readonly string[];
  /** A folder's real path (links resolved). */
  readonly realFolder: (folder: string) => Promise<string>;
}

/**
 * A repository's harness files (hooks, env, status line, helpers, rules) behind the same approval (docs/repo-trust.md):
 * the service, the subsystem its two routes answer, and the REQUIRED launch-parts gate.
 */
export function repoFilesFeature(deps: RepoFilesFeatureDeps): {
  readonly subsystem: RepoFilesSubsystem;
  readonly gate: RepoFilesGate;
  /** A ferret changed (`ferret.changed`): an ask that waits for nobody any more is closed. */
  readonly changed: RepoFiles['changed'];
  /** A boot: a ferret approved a moment ago and never started is tried by itself (never one approved long ago). */
  readonly boot: RepoFiles['boot'];
} {
  const { kernel, ferrets } = deps;
  const subjects: RepoFilesDeps['ferrets'] = {
    get: async id => {
      const ferret = await ferrets.get(id as FerretId);
      return ferret?.folder === undefined
        ? undefined
        : { id: ferret.id, harness: ferret.harness, folder: ferret.folder };
    },
    status: async id => {
      const ferret = await ferrets.get(id as FerretId);
      return ferret === undefined
        ? undefined
        : {
            stopped: ferret.state === 'stopped',
            stoppedOnPurpose: ferret.cause?.kind === 'stopped',
            refusedStart: ferret.cause?.kind === 'start_failed',
            // Anything written to the ferret moves its state time or its count of launches.
            mark: `${ferret.stateAt}|${ferret.launchCount ?? 0}`,
          };
    },
    // Only the code `refused` can have come before a pane was started; any other answer is never tried again by itself.
    resume: async id =>
      resumeAnswerOf(await ferrets.resume(id as FerretId, undefined, { origin: { kind: 'person' }, automatic: true })),
  };
  const files = new RepoFiles({
    reader: new RootRepoFilesReader(
      (ferret, folder) => ({ root: kernel.roots.root('work', { ferret: ferret as FerretId }), base: folder }),
      // The main checkout of a linked worktree is outside the ferret's folder: a read-only root scoped to it, narrowed by the reader to two names.
      folder => kernel.roots.root('imports', { subfolder: folder, within: folder }),
    ),
    state: deps.state,
    facts: gitRepoFacts(kernel.spawn, deps.realFolder),
    orgs: deps.orgs,
    // The gate's own family table: Claude Code, Codex and Kiro; every other key passes through (docs/repo-trust.md).
    family: repoFilesFamilyOfKey,
    ferrets: subjects,
    asks: new AsksRepoFiles(() => deps.asks),
    redact: maskedText(kernel.redaction),
    now: () => new Date(kernel.clock.nowMs()).toISOString(),
    log: line => kernel.log.warn(line),
    retry: {
      sleep: async ms => await kernel.clock.sleep(milliseconds(ms), kernel.lifecycle.signal).catch(() => undefined),
      nowMs: () => kernel.clock.nowMs(),
      stopped: () => kernel.lifecycle.stopping(),
      log: line => kernel.log.info(line),
    },
  });
  /** The ferret a repository-files read or approval is about, as the files family and folder it is judged by. */
  const subject = async (id: string) => {
    const ferret = await subjects.get(id);
    if (ferret === undefined) throw new McpInventoryRefusal(404, 'not-found', `no ferret ${id}`);
    return ferret;
  };
  return {
    subsystem: {
      read: async id => (await files.read(await subject(id))).read,
      approve: async (id, request) => await files.approve(await subject(id), request.digest),
    },
    gate: new RepoFilesGate(files),
    changed: (ferret, change, replacing) => files.changed(ferret, change, replacing),
    boot: () => files.boot(),
  };
}
