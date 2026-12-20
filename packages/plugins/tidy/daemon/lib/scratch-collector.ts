/** Tidy owns stopped scratch children; Core owns checkouts. Unknown or shared folders always stay. */
import type { FerretSummary, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { FencedPath } from '@ferretry/kernel/contract';
import type { ScratchEntry, ScratchPlanView, ScratchSweepView } from '../../contract/index.ts';
import type { ScratchFolders } from './scratch-folders.ts';
import type { ScratchTrash } from './scratch-trash.ts';
import { inspectScratchTree } from './scratch-tree.ts';
import { scratchEligibility } from './scratch-policy.ts';

export interface ScratchConfig {
  readonly enabled: boolean;
  readonly ttlHours: number;
  readonly perSweep: number;
}
export interface ScratchPorts {
  readonly ferrets: Pick<FerretsApi, 'list'>;
  readonly worktrees: ScratchFolders;
  readonly nowMs: () => number;
  readonly config: () => ScratchConfig;
  readonly trash: Pick<ScratchTrash, 'move' | 'purge'>;
  readonly withFolderLease: (folder: string, move: () => Promise<void>) => Promise<void>;
}
interface Scan {
  readonly entries: readonly ScratchEntry[];
  readonly bytes: number;
  readonly newestMtimeMs: number | undefined;
  readonly gitWorktree: boolean;
}
const overlaps = (left: string, right: string): boolean =>
  left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);

export class ScratchCollector {
  constructor(private readonly ports: ScratchPorts) {}

  async plan(limit = this.ports.config().perSweep): Promise<readonly ScratchPlanView[]> {
    const { ferrets, worktrees } = this.ports;
    const root = worktrees.resolve('');
    if (!root.ok) return [];
    const all = await ferrets.list();
    const liveFolders = all
      .filter(ferret => ferret.state !== 'stopped')
      .map(ferret => worktrees.resolve(ferret.folder));
    const stopped = all
      .filter(ferret => ferret.state === 'stopped')
      .sort((left, right) => Date.parse(left.stateAt) - Date.parse(right.stateAt));
    const plans: ScratchPlanView[] = [];
    const ttlMs = Math.max(1, this.ports.config().ttlHours) * 3_600_000;
    for (const ferret of stopped) {
      if (plans.filter(plan => plan.eligible).length >= limit) break;
      const folder = worktrees.resolve(ferret.folder);
      if (!folder.ok || folder.value === root.value) continue;
      const reserved = `${root.value}/.fy-trash`.toLowerCase();
      if (folder.value.toLowerCase() === reserved || folder.value.toLowerCase().startsWith(`${reserved}/`)) continue;
      const scan = await this.scan(folder.value);
      if (scan === undefined || scan.entries.length === 0) continue;
      const verdict = scratchEligibility({
        stopped: true,
        stoppedAtMs: Date.parse(ferret.stateAt),
        newestMtimeMs: scan.newestMtimeMs,
        nowMs: this.ports.nowMs(),
        ttlMs,
        gitWorktree: scan.gitWorktree,
        sharedWithLive: liveFolders.some(live => live.ok && overlaps(live.value, folder.value)),
      });
      plans.push(viewOf(ferret, folder.value, scan, verdict));
    }
    return plans;
  }

  async sweep(force = false): Promise<ScratchSweepView> {
    if (!force && !this.ports.config().enabled) return { ferrets: 0, bytes: 0, failures: 0 };
    await this.ports.trash.purge();
    let ferrets = 0,
      bytes = 0,
      failures = 0;
    for (const plan of await this.plan()) {
      if (!plan.eligible) continue;
      try {
        await this.ports.withFolderLease(plan.directory, async () => {
          let moved = false;
          for (const entry of plan.entries) {
            try {
              const path = this.ports.worktrees.resolve(`${plan.directory}/${entry.name}`);
              if (!path.ok) throw new Error('scratch child cannot be resolved');
              await this.ports.trash.move(path.value, String(plan.ferret), entry.bytes, async () => {
                // Re-read the owner, descendants and whole folder while starts/renames share this lease.
                const fresh = (await this.plan(Number.MAX_SAFE_INTEGER)).find(
                  row => row.ferret === plan.ferret && row.directory === plan.directory,
                );
                if (fresh?.eligible !== true || !fresh.entries.some(row => row.name === entry.name))
                  throw new Error('scratch owner or folder changed');
              });
              moved = true;
              bytes += entry.bytes;
            } catch {
              failures += 1;
            }
          }
          if (moved) ferrets += 1;
        });
      } catch {
        failures += plan.entries.length;
      }
    }
    return { ferrets, bytes, failures };
  }

  private async scan(directory: FencedPath): Promise<Scan | undefined> {
    const { worktrees } = this.ports;
    let names: readonly string[];
    try {
      names = await worktrees.list(directory);
    } catch {
      return undefined;
    }
    const entries: ScratchEntry[] = [];
    let bytes = 0,
      newest: number | undefined;
    let gitWorktree = names.some(name => name.toLowerCase() === '.git' || name.startsWith('.fy-remove-'));
    for (const name of names) {
      const child = worktrees.resolve(`${directory}/${name}`);
      if (!child.ok) {
        gitWorktree = true;
        continue;
      }
      const measured = await inspectScratchTree(worktrees, child.value);
      gitWorktree ||= measured.gitWorktree;
      newest = Math.max(newest ?? 0, measured.newestMtimeMs ?? 0);
      entries.push({ name, bytes: measured.bytes, kind: measured.kind });
      bytes += measured.bytes;
    }
    entries.sort((left, right) => right.bytes - left.bytes);
    return { entries, bytes, newestMtimeMs: newest, gitWorktree };
  }
}

function viewOf(
  ferret: FerretSummary,
  directory: string,
  scan: Scan,
  verdict: { readonly eligible: boolean; readonly reason?: string },
): ScratchPlanView {
  const base = { ferret: ferret.id, name: ferret.name, directory, bytes: scan.bytes, entries: [...scan.entries] };
  return verdict.eligible
    ? { ...base, eligible: true }
    : { ...base, eligible: false, reason: verdict.reason ?? 'not eligible' };
}
