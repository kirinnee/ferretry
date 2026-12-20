import { SystemMonotonicClock } from '../session/health/system-monotonic-clock.ts';
import type { MonotonicClockPort } from '../../lib/session/health/types.ts';
import path from 'node:path';
import type { WorktreeFileSystem } from '../../lib/worktrees/ports.ts';
import type { ManagedWorktree, RecordRemovalIdentity } from '../../lib/worktrees/types.ts';
import { WorktreeError } from '../../lib/worktrees/errors.ts';
import {
  quarantinePath,
  trashLockReason,
  verifyRemovalMetadata,
  removeQuarantinedCheckout,
  removeRecordedMetadata,
} from './quarantine.ts';

const refuse = (): never => {
  throw new WorktreeError('unsafe_remove', 'the recorded trash identity, lock or ownership changed; kept');
};

/** The retained version of the existing quarantine. Git's locked registration keeps its original backlink for restore. */
export class RetainedQuarantine {
  constructor(
    private readonly files: WorktreeFileSystem,
    private readonly processInUse: (folder: string) => Promise<boolean | undefined>,
    private readonly unchanged: (entry: ManagedWorktree) => Promise<void>,
    private readonly idle?: (entry: ManagedWorktree) => Promise<void>,
    private readonly monotonic: MonotonicClockPort = new SystemMonotonicClock(),
  ) {}

  private async verify(entry: ManagedWorktree, check: () => Promise<void>, allowUnlocked = false): Promise<void> {
    await check();
    const expected = entry.trash?.identity;
    if (expected === undefined) return refuse();
    await verifyRemovalMetadata(
      this.files,
      entry,
      expected,
      true,
      allowUnlocked || expected.metadataCleanupStarted === true,
      trashLockReason(entry),
    );
    const owner = path.join(entry.gitDir, 'worktree-owner');
    const alreadyUnlinked = expected.metadataCleanupStarted === true && (await this.files.type(owner)) === 'missing';
    if (!alreadyUnlinked && (await this.files.readText(owner)) !== entry.ownershipToken) refuse();
  }

  /** Returns held or original. Any third incarnation is preserved and refused. */
  async location(entry: ManagedWorktree, check: () => Promise<void>): Promise<'held' | 'original'> {
    try {
      await this.verify(entry, check, true);
      const original = await this.files.type(entry.path);
      const trash = quarantinePath(entry);
      const held = await this.files.type(trash);
      if (held === 'directory' && (await this.files.directoryIdentity(trash)) === entry.trash!.identity.checkout) {
        await this.verify(entry, check);
        if (original !== 'missing')
          throw new WorktreeError('destination_exists', 'the original name is occupied; trash kept');
        return 'held';
      }
      if (
        held === 'missing' &&
        original === 'directory' &&
        (await this.files.directoryIdentity(entry.path)) === entry.trash!.identity.checkout
      )
        return 'original';
      return refuse();
    } catch (error) {
      throw new WorktreeError(
        error instanceof WorktreeError ? error.code : 'unsafe_remove',
        'retained files are at ' +
          quarantinePath(entry) +
          '; ' +
          (error instanceof WorktreeError ? error.message : 'repository metadata cannot be verified'),
      );
    }
  }

  async restore(entry: ManagedWorktree, check: () => Promise<void>): Promise<void> {
    const at = await this.location(entry, check);
    if (at === 'held') {
      await this.files.restoreQuarantine(
        quarantinePath(entry),
        entry.path,
        entry.trash!.identity.checkout,
        async () => await this.verify(entry, check),
      );
    }
    await this.verify(entry, check, true);
    if ((await this.files.directoryIdentity(entry.path)) !== entry.trash!.identity.checkout) return refuse();
    const lock = path.join(entry.gitDir, 'locked');
    if ((await this.files.type(lock)) !== 'missing') {
      await this.files.removeFile(lock, async () => await this.verify(entry, check));
    }
  }

  async purge(
    entry: ManagedWorktree,
    check: () => Promise<void>,
    record: RecordRemovalIdentity,
    cooperate?: () => Promise<void>,
  ): Promise<void> {
    const expected = entry.trash!.identity;
    if ((await this.files.type(entry.path)) !== 'missing') return refuse();
    // A completed metadata cleanup can be confirmed without reopening anything that disappeared.
    if (expected.metadataCleanupStarted && (await this.files.type(entry.gitDir)) === 'missing') {
      await check();
      if (
        (await this.files.type(quarantinePath(entry))) !== 'missing' ||
        (await this.files.directoryIdentity(entry.commonDir)) !== expected.commonDirectory
      )
        return refuse();
      return;
    }
    await this.verify(entry, check);
    if (expected.checkoutRemoved && (await this.files.type(quarantinePath(entry))) !== 'missing') return refuse();
    let looked = false;
    let idleAt: number | undefined;
    let proofAt: number | undefined,
      proofEntries = 0;
    let chunkAt = this.monotonic.elapsedMs(),
      entries = 0;
    const guarded: WorktreeFileSystem = {
      ...this.files,
      removeTree: async (target, identity, veto) =>
        await this.files.removeTree(target, identity, async relative => {
          const checkout = target === quarantinePath(entry);
          let reacquired = false;
          // Keep the descriptor walk alive: restarting it can lose the ignore files already unlinked.
          if (
            checkout &&
            looked &&
            cooperate !== undefined &&
            (++entries >= 256 || this.monotonic.elapsedMs() - chunkAt >= 250)
          ) {
            await cooperate();
            entries = 0;
            chunkAt = this.monotonic.elapsedMs();
            reacquired = true;
          }
          // The native walk still proves every child/parent identity. Expensive external evidence is sampled.
          if (
            checkout &&
            looked &&
            !reacquired &&
            relative !== undefined &&
            relative !== '' &&
            path.basename(relative) !== '.git' &&
            ++proofEntries < 256 &&
            proofAt !== undefined &&
            this.monotonic.elapsedMs() - proofAt < 1000
          )
            return;
          proofAt = this.monotonic.elapsedMs();
          proofEntries = 0;
          await check();
          if ((await this.files.type(entry.path)) !== 'missing') return refuse();
          if (!looked) {
            if ((await this.files.type(quarantinePath(entry))) !== 'missing') {
              if ((await this.processInUse(quarantinePath(entry))) !== false) return refuse();
              await this.unchanged(entry);
              if (entry.trash!.phase !== 'purging') await record(expected);
            }
            looked = true;
          }
          await veto?.();
          if (
            checkout &&
            (await this.files.readText(path.join(entry.gitDir, 'worktree-owner'))) !== entry.ownershipToken
          )
            return refuse();
          if (
            target === quarantinePath(entry) &&
            (idleAt === undefined || this.monotonic.elapsedMs() - idleAt >= 1000)
          ) {
            await this.idle?.(entry);
            idleAt = this.monotonic.elapsedMs();
          }
        }),
    };
    let completed = expected;
    if (!expected.checkoutRemoved) {
      if (entry.trash!.phase === 'purging' && (await this.files.type(quarantinePath(entry))) === 'missing') {
        completed = { ...expected, checkoutRemoved: true };
        await record(completed);
      } else completed = await removeQuarantinedCheckout(guarded, entry, expected, record, trashLockReason(entry));
    }
    await removeRecordedMetadata(guarded, entry, completed, record, trashLockReason(entry));
  }
}
