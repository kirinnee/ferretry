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
    readonly unchanged: (entry: ManagedWorktree) => Promise<void>,
    private readonly idle: (entry: ManagedWorktree) => Promise<void>,
    private readonly monotonic: MonotonicClockPort = new SystemMonotonicClock(),
    private readonly withFolderLease?: <T>(folder: string, run: () => Promise<T>) => Promise<T>,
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

  private async noLocalRefs(entry: ManagedWorktree): Promise<void> {
    // Git leaves empty private ref directories. Any leaf, unreadable listing or non-directory remains evidence.
    let inspected = 0;
    const containsRef = async (folder: string): Promise<boolean> => {
      if (++inspected > 256) return true;
      const kind = await this.files.type(folder);
      if (kind === 'missing') return false;
      if (kind !== 'directory') return true;
      const names = await this.files.listDirectory(folder);
      if (names.length > 256) return true;
      for (const name of names) {
        if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) return true;
        if (await containsRef(path.join(folder, name))) return true;
      }
      return false;
    };
    if (
      (await containsRef(path.join(entry.gitDir, 'refs'))) ||
      (await this.files.type(path.join(entry.gitDir, 'packed-refs'))) !== 'missing'
    )
      throw new WorktreeError('unsafe_remove', 'worktree-local refs are present; trash and metadata kept');
  }

  async purge(
    entry: ManagedWorktree,
    check: () => Promise<void>,
    record: RecordRemovalIdentity,
    permit: () => void,
    cooperate?: () => Promise<void>,
  ): Promise<void> {
    let current = entry;
    const expected = current.trash!.identity;
    if ((await this.files.type(current.path)) !== 'missing') return refuse();
    if (expected.metadataCleanupStarted && (await this.files.type(current.gitDir)) === 'missing') {
      await check();
      if (
        (await this.files.type(quarantinePath(current))) !== 'missing' ||
        (await this.files.directoryIdentity(current.commonDir)) !== expected.commonDirectory
      )
        return refuse();
      return;
    }
    const lease = this.withFolderLease;
    if (lease === undefined)
      throw new WorktreeError('unsafe_remove', 'folder launch exclusion unavailable; trash kept');
    await this.verify(current, check);
    await this.noLocalRefs(current);
    if (expected.checkoutRemoved && (await this.files.type(quarantinePath(current))) !== 'missing') return refuse();
    let recorded = current.trash!.phase === 'purging' || current.trash!.phase === 'purge-pending';
    // Set when the permission was just given for a delete: from then on a delete may have run.
    let armed = false;
    const save: RecordRemovalIdentity = async (identity, phase) => {
      await record(identity, phase);
      current = { ...current, trash: { ...current.trash!, phase: phase ?? 'purging', identity } };
      recorded = true;
    };
    // The row says `purging` (no restore) only from the first delete that may have run; until then it stays `purge-pending`,
    // which restores like a held checkout, so a permission revoked before the first delete (while the journal write is in
    // flight included) leaves a checkout that is whole AND restorable.
    const begun = async () => {
      if (armed && current.trash!.phase === 'purge-pending') await save(current.trash!.identity);
    };
    const handoff = new Error('yield retained checkout purge');
    const guarded: WorktreeFileSystem = {
      ...this.files,
      removeTree: async (target, identity, veto) => {
        const checkout = target === quarantinePath(current);
        // The first walk inspects the whole tree (fence and device); a walk reopened after a handoff looks at every
        // remaining entry's device again, since a mount can arrive in the gap.
        let reopened = false;
        // The kernel asks this immediately before each unlink and rmdir: after it returns, a delete may run.
        const armedPermit = () => {
          permit();
          if (checkout) armed = true;
        };
        for (;;) {
          try {
            return await lease(quarantinePath(current), async () => {
              let looked = false,
                entries = 0,
                proofEntries = 0;
              let chunkAt = this.monotonic.elapsedMs();
              // How long the kernel looked at the tree before its first delete (the pre-pass of this walk).
              const walkAt = chunkAt;
              let inspected: number | undefined;
              let idleAt: number | undefined, proofAt: number | undefined;
              return await this.files.removeTree(
                target,
                identity,
                async relative => {
                  inspected ??= this.monotonic.elapsedMs() - walkAt;
                  if (checkout) await begun();
                  if (checkout && looked && cooperate !== undefined) {
                    const spent = this.monotonic.elapsedMs() - chunkAt;
                    // A chunk runs at least as long as the pass that opened it took: each pass looks at everything left,
                    // so a fixed chunk would make the purge grow with the square of the tree.
                    if ((++entries >= 256 || spent >= 250) && spent >= inspected) throw handoff;
                  }
                  if (
                    checkout &&
                    looked &&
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
                  if ((await this.files.type(current.path)) !== 'missing') return refuse();
                  await veto?.();
                  await this.noLocalRefs(current);
                  if (
                    checkout &&
                    (await this.files.readText(path.join(current.gitDir, 'worktree-owner'))) !== current.ownershipToken
                  )
                    return refuse();
                  if (checkout && !looked) {
                    if ((await this.processInUse(target)) !== false) return refuse();
                    await this.unchanged(current);
                    // Every refusal above and this complete occupancy proof precedes the irreversible journal phase.
                    await this.idle(current);
                    idleAt = this.monotonic.elapsedMs();
                    // Permission gone during the proofs: nothing is recorded, so the checkout stays restorable.
                    permit();
                    if (!recorded) await save(expected, 'purge-pending');
                    // The journal write is asynchronous: ask again now that it has landed, before any delete.
                    permit();
                    looked = true;
                    chunkAt = this.monotonic.elapsedMs();
                  } else if (checkout && (idleAt === undefined || this.monotonic.elapsedMs() - idleAt >= 1000)) {
                    await this.idle(current);
                    idleAt = this.monotonic.elapsedMs();
                  }
                },
                reopened ? true : undefined,
                armedPermit,
              );
            });
          } catch (error) {
            if (error !== handoff) throw error;
          } finally {
            // Every way out of a walk that ran a delete (a refusal included) leaves the row `purging`.
            if (checkout) await begun();
          }
          reopened = true;
          // Both the native descriptors and launch/terminal lease have closed. Reopen from the held root
          // only after the worktree queue is reacquired, so a subtree moved out in the gap is never reached.
          await cooperate?.();
        }
      },
    };
    let completed = expected;
    if (!expected.checkoutRemoved) {
      if (current.trash!.phase !== 'held' && (await this.files.type(quarantinePath(current))) === 'missing') {
        completed = { ...expected, checkoutRemoved: true };
        await save(completed);
      } else completed = await removeQuarantinedCheckout(guarded, current, expected, save, trashLockReason(current));
    }
    await removeRecordedMetadata(guarded, current, completed, save, trashLockReason(current));
  }
}
