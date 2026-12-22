import type { TrashAuthorization } from '@ferretry/core-ferrets/contract';
import should from 'should';
import { WardenDiskGuard } from '../../../../daemon/lib/disk-guard.ts';
import { WardenScratchGuard } from '../../../../daemon/lib/scratch-guard.ts';
import { enabled, harness } from '../../sweep-harness.ts';
import { expectOwnerHeard, none } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case machine-10, "Disk fills" (site-warden machine.mdx). Test: "fill the disk to 92 %. Temp folders go to trash; a
 * folder with unpushed work stays." The hourly cleanup, switched on: a finished ferret's temp folder is moved to the
 * trash (held for days, not deleted); a work folder is only named to Tidy, which refuses one with unpushed work, and the
 * Warden then leaves it where it is. A blessed owner's folder is never offered. The owner hears nothing: it "asks you:
 * never". Which folders are candidates (and the clean/pushed/7-day proof) is Core's and Tidy's; this proves the Warden's
 * share: it moves only what they list, and a refusal stays a refusal.
 */

type Candidate = { path: string; owner: string; endedAt: string };
const ENDED = '2026-12-01T00:00:00.000Z';
const temp: Candidate = { path: '/tmp/claude-1000/s/000000000001', owner: 'ended-temp', endedAt: ENDED };
const unpushed: Candidate = { path: '/work/unpushed', owner: 'ended-unpushed', endedAt: ENDED };

const keptNone = async (): Promise<ReadonlySet<string>> => new Set();

proofScenario('machine-10', 'fill the disk to 92 %', () => {
  proofTest(
    'should trash the temp folder, keep the folder with unpushed work, and tell the owner nothing',
    async () => {
      // Arrange
      const trashedScratch: string[] = [];
      const namedToTidy: string[] = [];
      const records: { folder: string; trashed: boolean; reason: string }[] = [];
      const record = (folder: string, result: { readonly trashed: boolean; readonly reason: string }) =>
        void records.push({ folder, ...result });
      const scratch = new WardenScratchGuard({
        enabled: async () => true,
        enabledNow: () => true,
        blessingRevision: () => 0,
        ferrets: {
          recordScratch: async () => undefined,
          scratchTrashCandidates: async () => [temp],
          trashScratch: async request => {
            trashedScratch.push(request.path);
            return { expiresAt: 'in 7 days' } as never;
          },
          purgeScratch: async () => undefined,
        },
        kept: keptNone,
        record,
      });
      const disk = new WardenDiskGuard({
        enabled: async () => true,
        enabledNow: () => true,
        blessingRevision: () => 0,
        ferrets: { worktreeTrashCandidates: async () => [unpushed], purgeTrashed: async () => undefined },
        tidy: () => ({
          trashReady: () => true,
          // Tidy's own proof: a folder with unpushed work is refused.
          trashMergedWorktree: async (path: string, _authorized: TrashAuthorization) => {
            namedToTidy.push(path);
            return { trashed: false, reason: 'it has a commit that is not pushed; kept' };
          },
        }),
        kept: keptNone,
        record,
      });
      const subject = harness({ config: enabled() });

      // Act
      await scratch.look();
      await disk.look();
      await subject.service.run({ force: false });

      // Assert
      should(trashedScratch).eql([temp.path]);
      should(namedToTidy).eql([unpushed.path]);
      should(records.find(entry => entry.folder === temp.path)).containEql({ trashed: true });
      should(records.find(entry => entry.folder === unpushed.path)).containEql({ trashed: false });
      expectOwnerHeard(subject, none());
    },
  );

  proofTest('should offer nothing of a blessed owner, and nothing at all while the Warden is off', async () => {
    // Arrange
    const trashedScratch: string[] = [];
    let armed = true;
    let blessed = new Set<string>([temp.owner]);
    const scratch = new WardenScratchGuard({
      enabled: async () => armed,
      enabledNow: () => armed,
      blessingRevision: () => 0,
      ferrets: {
        recordScratch: async () => undefined,
        scratchTrashCandidates: async () => [temp],
        trashScratch: async request => {
          trashedScratch.push(request.path);
          return { expiresAt: 'in 7 days' } as never;
        },
        purgeScratch: async () => undefined,
      },
      kept: async () => blessed,
      record: () => {},
    });
    const subject = harness({ config: enabled() });

    // Act: blessed first, then unblessed but the Warden switched off.
    await scratch.look();
    blessed = new Set();
    armed = false;
    await scratch.look();
    await subject.service.run({ force: false });

    // Assert
    should(trashedScratch).eql([]);
    expectOwnerHeard(subject, none());
  });
});
