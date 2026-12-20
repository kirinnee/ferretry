import { describe, it } from 'bun:test';
import should from 'should';
import {
  diskPressure,
  isMovablePath,
  tempFolderVerdict,
  trashExpired,
  workFolderVerdict,
  TRASH_RETENTION_MS,
  type FolderRefusal,
  type TempFolderFacts,
  type WorkFolderFacts,
} from '../../daemon/lib/leftovers.ts';
import type { WardenFolderPort, WardenTrashEntry, WardenTrashPort } from '../../daemon/lib/ports.ts';
import { WardenDiskGuard } from '../../daemon/lib/trash.ts';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const ago = (ms: number): string => new Date(NOW - ms).toISOString();

const folder = (overrides: Partial<WorkFolderFacts> = {}): WorkFolderFacts => ({
  path: '/home/u/.ferretry-worktrees/repo/feature',
  kind: 'linked-worktree',
  head: 'a'.repeat(40),
  owners: [{ sessionId: 's1', ended: true, endedAt: ago(3 * HOUR) }],
  tree: 'clean',
  onRemote: 'all',
  merged: 'all',
  locked: false,
  operation: 'none',
  inUse: false,
  ...overrides,
});

const temp = (overrides: Partial<TempFolderFacts> = {}): TempFolderFacts => ({
  path: '/tmp/ferretry-test-1',
  kind: 'test',
  touchedAt: ago(5 * HOUR),
  inUse: false,
  ...overrides,
});

describe('how full the disk is', () => {
  it.each([
    [0.5, 'ok'],
    [0.1, 'ok'],
    [0.099, 'clear'],
    [0.05, 'clear'],
    [0.049, 'hold'],
    [0, 'hold'],
  ] as const)('should read %s free as %s', (free, expected) => {
    // Act / Assert
    should(diskPressure(free)).equal(expected);
  });

  it.each([[undefined], [Number.NaN], [-0.1], [1.5]])('should never act on a reading of %s', free => {
    // Act / Assert
    should(diskPressure(free)).equal('ok');
  });
});

describe('a path the guard will touch', () => {
  it.each(['/home/u/work', '/tmp/ferretry-test-1', '/a/b/c'])('should accept %s', path => {
    // Act / Assert
    should(isMovablePath(path)).equal(true);
  });

  it.each(['', '/', '/home', 'relative/path', '/a//b', '/a/./b', '/a/../b', '/a/b/', '/a/\0/b'])(
    'should refuse %j',
    path => {
      // Act / Assert
      should(isMovablePath(path)).equal(false);
    },
  );
});

describe('which work folders go to the trash', () => {
  it('should trash a clean, merged folder whose ferret ended', () => {
    // Act / Assert
    should(workFolderVerdict(folder(), 'ok', NOW)).deepEqual({ trash: true, because: 'merged' });
  });

  it('should wait for the newest of several ferrets that shared the folder', () => {
    // Arrange
    const owners = [
      { sessionId: 's1', ended: true as const, endedAt: ago(5 * DAY) },
      { sessionId: 's2', ended: true as const, endedAt: ago(10 * 60_000) },
    ];

    // Act / Assert
    should(workFolderVerdict(folder({ owners }), 'ok', NOW)).deepEqual({ trash: false, refusal: 'ended-too-recently' });
  });

  it('should count an end with no readable instant as just now', () => {
    // Act / Assert
    should(workFolderVerdict(folder({ owners: [{ sessionId: 's1', ended: true }] }), 'ok', NOW)).deepEqual({
      trash: false,
      refusal: 'ended-too-recently',
    });
  });

  // One row per refuse path of the work-folder rule: none of these may ever move.
  it.each<[string, Partial<WorkFolderFacts>, FolderRefusal]>([
    ['the path is not absolute', { path: 'repo/feature' }, 'unsafe-path'],
    ['the path climbs out', { path: '/home/u/../root/x' }, 'unsafe-path'],
    ['it is a main checkout', { kind: 'main-checkout' }, 'not-a-linked-worktree'],
    ['git does not know it', { kind: 'not-git' }, 'not-a-linked-worktree'],
    ['it is gone', { kind: 'missing' }, 'not-a-linked-worktree'],
    ['its kind could not be read', { kind: 'unknown' }, 'not-a-linked-worktree'],
    ['no ferret is known to have worked there', { owners: [] }, 'no-owner'],
    ['its ferret is still live', { owners: [{ sessionId: 's1', ended: false }] }, 'owner-not-ended'],
    ['its ferret could not be read', { owners: [{ sessionId: 's1', ended: 'unknown' }] }, 'owner-not-ended'],
    [
      'one of two ferrets is still live',
      {
        owners: [
          { sessionId: 's1', ended: true, endedAt: ago(DAY) },
          { sessionId: 's2', ended: false },
        ],
      },
      'owner-not-ended',
    ],
    [
      'its ferret ended a minute ago',
      { owners: [{ sessionId: 's1', ended: true, endedAt: ago(60_000) }] },
      'ended-too-recently',
    ],
    ['it is locked', { locked: true }, 'locked'],
    ['its lock could not be read', { locked: 'unknown' }, 'locked'],
    ['a shell is in it', { inUse: true }, 'in-use'],
    ['use could not be read', { inUse: 'unknown' }, 'in-use'],
    ['a rebase is half done', { operation: 'in-progress' }, 'operation-in-progress'],
    ['the operation could not be read', { operation: 'unknown' }, 'operation-in-progress'],
    ['it has uncommitted or untracked changes', { tree: 'dirty' }, 'uncommitted-changes'],
    ['its changes could not be read', { tree: 'unknown' }, 'changes-unknown'],
    ['a commit is on no remote branch', { onRemote: 'some-missing', merged: 'some-missing' }, 'unpushed-commits'],
    ['it claims merged yet unpushed', { onRemote: 'some-missing' }, 'unpushed-commits'],
    ['its remote state could not be read', { onRemote: 'unknown' }, 'commits-unknown'],
    ['its merged state could not be read', { merged: 'unknown' }, 'commits-unknown'],
    ['it is pushed but not merged, and the disk is fine', { merged: 'some-missing' }, 'pushed-not-merged'],
  ])('should leave it where it is when %s', (_name, overrides, refusal) => {
    // Act / Assert
    should(workFolderVerdict(folder(overrides), 'ok', NOW)).deepEqual({ trash: false, refusal });
  });

  it('should never touch unpushed work, however full the disk', () => {
    // Arrange
    const unpushed = folder({
      onRemote: 'some-missing',
      merged: 'some-missing',
      owners: [{ sessionId: 's1', ended: true, endedAt: ago(30 * DAY) }],
    });

    // Act / Assert
    for (const pressure of ['ok', 'clear', 'hold'] as const) {
      should(workFolderVerdict(unpushed, pressure, NOW)).deepEqual({ trash: false, refusal: 'unpushed-commits' });
    }
  });

  describe('under disk pressure', () => {
    const pushedOnly = (endedAgo: number): WorkFolderFacts =>
      folder({ merged: 'some-missing', owners: [{ sessionId: 's1', ended: true, endedAt: ago(endedAgo) }] });

    it('should also trash a pushed folder whose ferret ended over 7 days ago', () => {
      // Act / Assert
      for (const pressure of ['clear', 'hold'] as const) {
        should(workFolderVerdict(pushedOnly(8 * DAY), pressure, NOW)).deepEqual({
          trash: true,
          because: 'pushed-and-old',
        });
      }
    });

    it('should keep a pushed folder whose ferret ended less than 7 days ago', () => {
      // Act / Assert
      should(workFolderVerdict(pushedOnly(TRASH_RETENTION_MS - 1), 'clear', NOW)).deepEqual({
        trash: false,
        refusal: 'pushed-not-old-enough',
      });
    });

    it('should still keep a dirty folder', () => {
      // Act / Assert
      should(workFolderVerdict({ ...pushedOnly(30 * DAY), tree: 'dirty' }, 'hold', NOW)).deepEqual({
        trash: false,
        refusal: 'uncommitted-changes',
      });
    });
  });
});

describe('which temp and test folders go to the trash', () => {
  it('should trash an idle one while the disk is short', () => {
    // Act / Assert
    for (const pressure of ['clear', 'hold'] as const) {
      should(tempFolderVerdict(temp(), pressure, NOW)).deepEqual({ trash: true, because: 'unused-temp' });
    }
  });

  it.each<[string, Partial<TempFolderFacts>, 'ok' | 'clear', FolderRefusal]>([
    ['the disk is fine', {}, 'ok', 'not-under-disk-pressure'],
    ['the path is not safe', { path: '/tmp' }, 'clear', 'unsafe-path'],
    ['something is using it', { inUse: true }, 'clear', 'in-use'],
    ['use could not be read', { inUse: 'unknown' }, 'clear', 'in-use'],
    ['it changed a minute ago', { touchedAt: ago(60_000) }, 'clear', 'touched-too-recently'],
    ['its age is unknown', { touchedAt: undefined }, 'clear', 'touched-too-recently'],
    ['its age is garbage', { touchedAt: 'later' }, 'clear', 'touched-too-recently'],
  ])('should leave it when %s', (_name, overrides, pressure, refusal) => {
    // Act / Assert
    should(tempFolderVerdict(temp(overrides), pressure, NOW)).deepEqual({ trash: false, refusal });
  });
});

describe('when the trash empties', () => {
  it('should purge at 7 days and not a moment before', () => {
    // Act / Assert
    should(trashExpired(ago(TRASH_RETENTION_MS), NOW)).equal(true);
    should(trashExpired(ago(TRASH_RETENTION_MS - 1), NOW)).equal(false);
  });

  it('should never purge on an instant it cannot read', () => {
    // Act / Assert
    should(trashExpired('soon', NOW)).equal(false);
  });
});

// ------------------------------------------------------------------------------------------------------------------

class FakeTrash implements WardenTrashPort {
  readonly entries: WardenTrashEntry[] = [];
  readonly moved: string[] = [];
  readonly purged: string[] = [];
  failMove = false;
  failList = false;
  failPurge = false;
  restoreAnswer: 'restored' | 'path-taken' | 'missing' = 'restored';
  restoredId: string | undefined;

  move(path: string, entry: Omit<WardenTrashEntry, 'id'>): Promise<WardenTrashEntry> {
    if (this.failMove) return Promise.reject(new Error('rename failed'));
    this.moved.push(path);
    const made = { ...entry, id: `t${this.entries.length + 1}` };
    this.entries.push(made);
    return Promise.resolve(made);
  }

  list(): Promise<readonly WardenTrashEntry[]> {
    return this.failList ? Promise.reject(new Error('trash unreadable')) : Promise.resolve([...this.entries]);
  }

  purge(id: string): Promise<void> {
    if (this.failPurge) return Promise.reject(new Error('purge failed'));
    this.purged.push(id);
    return Promise.resolve();
  }

  restore(id: string): Promise<'restored' | 'path-taken' | 'missing'> {
    this.restoredId = id;
    return Promise.resolve(this.restoreAnswer);
  }
}

class FakeFolders implements WardenFolderPort {
  free: number | undefined | Error = 0.5;
  work: readonly WorkFolderFacts[] | Error = [];
  temps: readonly TempFolderFacts[] | Error = [];
  /** What the second read answers, by path; absent: the same as the listing. */
  workAgain = new Map<string, WorkFolderFacts | undefined | Error>();
  tempAgain = new Map<string, TempFolderFacts | undefined | Error>();

  freeFraction(): Promise<number | undefined> {
    return this.free instanceof Error ? Promise.reject(this.free) : Promise.resolve(this.free);
  }

  workFolders(): Promise<readonly WorkFolderFacts[]> {
    return this.work instanceof Error ? Promise.reject(this.work) : Promise.resolve(this.work);
  }

  inspectWorkFolder(path: string): Promise<WorkFolderFacts | undefined> {
    const again = this.workAgain.has(path)
      ? this.workAgain.get(path)
      : (this.work as readonly WorkFolderFacts[]).find(candidate => candidate.path === path);
    return again instanceof Error ? Promise.reject(again) : Promise.resolve(again);
  }

  tempFolders(): Promise<readonly TempFolderFacts[]> {
    return this.temps instanceof Error ? Promise.reject(this.temps) : Promise.resolve(this.temps);
  }

  inspectTempFolder(path: string): Promise<TempFolderFacts | undefined> {
    const again = this.tempAgain.has(path)
      ? this.tempAgain.get(path)
      : (this.temps as readonly TempFolderFacts[]).find(candidate => candidate.path === path);
    return again instanceof Error ? Promise.reject(again) : Promise.resolve(again);
  }
}

const guardOf = () => {
  const folders = new FakeFolders();
  const trash = new FakeTrash();
  const guard = new WardenDiskGuard({
    folders,
    trash,
    nowMs: () => NOW,
    instant: ms => new Date(ms).toISOString(),
  });
  return { folders, trash, guard };
};

const entryOf = (id: string, ageMs: number, originalPath = `/x/${id}`): WardenTrashEntry => ({
  id,
  originalPath,
  kind: 'work',
  trashedAt: ago(ageMs),
  because: 'test',
});

describe('the disk guard sweep', () => {
  it('should move a clean merged folder to the trash and say why', async () => {
    // Arrange
    const { folders, trash, guard } = guardOf();
    folders.work = [folder()];

    // Act
    const sweep = await guard.sweep();

    // Assert
    should(trash.moved).deepEqual(['/home/u/.ferretry-worktrees/repo/feature']);
    should(sweep).containEql({ pressure: 'ok', startsHeld: false, deferred: 0 });
    should(sweep.records).have.length(1);
    should(sweep.records[0]).containEql({ path: '/home/u/.ferretry-worktrees/repo/feature', kind: 'work' });
    should(sweep.records[0]!.result).containEql({ outcome: 'trashed' });
    should(trash.entries[0]).containEql({ kind: 'work', trashedAt: new Date(NOW).toISOString() });
    should(trash.entries[0]!.because).match(/already merged/u);
  });

  it('should count the folders it leaves alone, by reason, and move none of them', async () => {
    // Arrange
    const { folders, trash, guard } = guardOf();
    folders.work = [
      folder({ path: '/w/a', tree: 'dirty' }),
      folder({ path: '/w/b', tree: 'dirty' }),
      folder({ path: '/w/c', onRemote: 'some-missing' }),
      folder({ path: '/w/d', owners: [{ sessionId: 's', ended: false }] }),
    ];

    // Act
    const sweep = await guard.sweep();

    // Assert
    should(trash.moved).deepEqual([]);
    should(sweep.records).deepEqual([]);
    should(sweep.leftAlone).deepEqual({ 'uncommitted-changes': 2, 'unpushed-commits': 1, 'owner-not-ended': 1 });
  });

  describe('the second look before a move', () => {
    it.each<[string, WorkFolderFacts | undefined | Error, string]>([
      ['it is gone', undefined, 'gone'],
      ['it has a new change', folder({ tree: 'dirty' }), 'uncommitted-changes'],
      [
        'it has a new commit',
        folder({ head: 'b'.repeat(40), onRemote: 'some-missing', merged: 'some-missing' }),
        'unpushed-commits',
      ],
      ['it moved to another commit that is also pushed', folder({ head: 'b'.repeat(40) }), 'changed-since-looked'],
      ['it has no head the second time', folder({ head: undefined }), 'changed-since-looked'],
      ['it answers for a different path', folder({ path: '/w/other' }), 'changed-since-looked'],
    ])('should keep it when %s', async (_name, again, refusal) => {
      // Arrange
      const { folders, trash, guard } = guardOf();
      folders.work = [folder({ path: '/w/a' })];
      folders.workAgain.set('/w/a', again);

      // Act
      const sweep = await guard.sweep();

      // Assert
      should(trash.moved).deepEqual([]);
      should(sweep.records).deepEqual([{ path: '/w/a', kind: 'work', result: { outcome: 'kept', refusal } }]);
    });

    it('should keep a folder the first listing had no head for', async () => {
      // Arrange
      const { folders, trash, guard } = guardOf();
      folders.work = [folder({ path: '/w/a', head: undefined })];

      // Act
      const sweep = await guard.sweep();

      // Assert
      should(trash.moved).deepEqual([]);
      should(sweep.records[0]!.result).deepEqual({ outcome: 'kept', refusal: 'changed-since-looked' });
    });

    it('should report a failed second read and move nothing', async () => {
      // Arrange
      const { folders, trash, guard } = guardOf();
      folders.work = [folder({ path: '/w/a' })];
      folders.workAgain.set('/w/a', new Error('git exploded'));

      // Act
      const sweep = await guard.sweep();

      // Assert
      should(trash.moved).deepEqual([]);
      should(sweep.records[0]!.result).deepEqual({ outcome: 'failed', error: 'git exploded' });
    });

    it('should say a thrown thing that is not an error as text', async () => {
      // Arrange
      const { folders, guard } = guardOf();
      folders.work = [folder({ path: '/w/a' })];
      folders.workAgain.set('/w/a', 'plain text' as unknown as Error);
      folders.inspectWorkFolder = () => Promise.reject('plain text');

      // Act
      const sweep = await guard.sweep();

      // Assert
      should(sweep.records[0]!.result).deepEqual({ outcome: 'failed', error: 'plain text' });
    });
  });

  it('should keep going past a folder whose move failed, and leave that one where it is', async () => {
    // Arrange
    const { folders, trash, guard } = guardOf();
    folders.work = [folder({ path: '/w/a' }), folder({ path: '/w/b' })];
    trash.failMove = true;

    // Act
    const sweep = await guard.sweep();

    // Assert
    should(sweep.records.map(record => record.result)).deepEqual([
      { outcome: 'failed', error: 'rename failed' },
      { outcome: 'failed', error: 'rename failed' },
    ]);
  });

  it('should move nothing and say so when the folder list cannot be read', async () => {
    // Arrange
    const { folders, trash, guard } = guardOf();
    folders.work = new Error('registry unreadable');

    // Act
    const sweep = await guard.sweep();

    // Assert
    should(trash.moved).deepEqual([]);
    should(sweep.records).deepEqual([
      { path: '(work folders)', kind: 'work', result: { outcome: 'failed', error: 'registry unreadable' } },
    ]);
  });

  it('should move at most 25 folders a sweep and count the rest for the next one', async () => {
    // Arrange
    const { folders, trash, guard } = guardOf();
    folders.work = Array.from({ length: 30 }, (_, index) => folder({ path: `/w/folder-${index}` }));

    // Act
    const sweep = await guard.sweep();

    // Assert
    should(trash.moved).have.length(25);
    should(sweep.deferred).equal(5);
  });

  describe('under disk pressure', () => {
    it('should clear a pushed, long-ended folder and an idle temp folder, and hold starts when nearly full', async () => {
      // Arrange
      const { folders, trash, guard } = guardOf();
      folders.free = 0.03;
      folders.work = [
        folder({
          path: '/w/old',
          merged: 'some-missing',
          owners: [{ sessionId: 's', ended: true, endedAt: ago(9 * DAY) }],
        }),
        folder({
          path: '/w/unpushed',
          onRemote: 'some-missing',
          merged: 'some-missing',
          owners: [{ sessionId: 's', ended: true, endedAt: ago(90 * DAY) }],
        }),
      ];
      folders.temps = [temp({ path: '/tmp/ferretry-test-1' }), temp({ path: '/tmp/ferretry-busy', inUse: true })];

      // Act
      const sweep = await guard.sweep();

      // Assert
      should(trash.moved).deepEqual(['/w/old', '/tmp/ferretry-test-1']);
      should(sweep).containEql({ pressure: 'hold', startsHeld: true });
      should(sweep.leftAlone).deepEqual({ 'unpushed-commits': 1, 'in-use': 1 });
      should(trash.entries.map(entry => entry.kind)).deepEqual(['work', 'temp']);
    });

    it('should not clear temp folders while the disk is fine', async () => {
      // Arrange
      const { folders, trash, guard } = guardOf();
      folders.temps = [temp()];

      // Act
      const sweep = await guard.sweep();

      // Assert
      should(trash.moved).deepEqual([]);
      should(sweep.leftAlone).deepEqual({});
    });

    it('should keep a temp folder that was used between the two looks', async () => {
      // Arrange
      const { folders, trash, guard } = guardOf();
      folders.free = 0.08;
      folders.temps = [temp()];
      folders.tempAgain.set('/tmp/ferretry-test-1', temp({ inUse: true }));

      // Act
      const sweep = await guard.sweep();

      // Assert
      should(trash.moved).deepEqual([]);
      should(sweep.records[0]!.result).deepEqual({ outcome: 'kept', refusal: 'in-use' });
    });

    it.each<[string, TempFolderFacts | undefined | Error, string]>([
      ['it is gone', undefined, 'gone'],
      ['it answers for another path', temp({ path: '/tmp/other-thing' }), 'changed-since-looked'],
    ])('should keep a temp folder when %s', async (_name, again, refusal) => {
      // Arrange
      const { folders, trash, guard } = guardOf();
      folders.free = 0.08;
      folders.temps = [temp()];
      folders.tempAgain.set('/tmp/ferretry-test-1', again);

      // Act
      const sweep = await guard.sweep();

      // Assert
      should(trash.moved).deepEqual([]);
      should(sweep.records[0]!.result).deepEqual({ outcome: 'kept', refusal });
    });

    it('should report a temp folder whose second read failed, and one that would not move', async () => {
      // Arrange
      const { folders, trash, guard } = guardOf();
      folders.free = 0.08;
      folders.temps = [temp({ path: '/tmp/ferretry-a' }), temp({ path: '/tmp/ferretry-b' })];
      folders.tempAgain.set('/tmp/ferretry-a', new Error('stat failed'));
      trash.failMove = true;

      // Act
      const sweep = await guard.sweep();

      // Assert
      should(sweep.records.map(record => record.result)).deepEqual([
        { outcome: 'failed', error: 'stat failed' },
        { outcome: 'failed', error: 'rename failed' },
      ]);
    });

    it('should move nothing and say so when the temp list cannot be read', async () => {
      // Arrange
      const { folders, trash, guard } = guardOf();
      folders.free = 0.08;
      folders.temps = new Error('readdir failed');

      // Act
      const sweep = await guard.sweep();

      // Assert
      should(trash.moved).deepEqual([]);
      should(sweep.records).deepEqual([
        { path: '(temp folders)', kind: 'temp', result: { outcome: 'failed', error: 'readdir failed' } },
      ]);
    });

    it('should count temp folders past the cap of one sweep', async () => {
      // Arrange
      const { folders, guard } = guardOf();
      folders.free = 0.08;
      folders.temps = Array.from({ length: 27 }, (_, index) => temp({ path: `/tmp/ferretry-${index}` }));

      // Act
      const sweep = await guard.sweep();

      // Assert
      should(sweep.deferred).equal(2);
    });
  });

  it('should act as if the disk were fine when it cannot read the disk', async () => {
    // Arrange
    const { folders, guard } = guardOf();
    folders.free = new Error('statfs failed');
    folders.work = [
      folder({
        path: '/w/old',
        merged: 'some-missing',
        owners: [{ sessionId: 's', ended: true, endedAt: ago(30 * DAY) }],
      }),
    ];

    // Act
    const sweep = await guard.sweep();

    // Assert
    should(sweep).containEql({ pressure: 'ok', startsHeld: false });
    should(sweep.leftAlone).deepEqual({ 'pushed-not-merged': 1 });
    should(await guard.startsHeld()).equal(false);
  });

  describe('the 7-day trash', () => {
    it('should purge what stayed its 7 days and keep the rest', async () => {
      // Arrange
      const { trash, guard } = guardOf();
      trash.entries.push(entryOf('old', 8 * DAY), entryOf('fresh', 6 * DAY));

      // Act
      const sweep = await guard.sweep();

      // Assert
      should(trash.purged).deepEqual(['old']);
      should(sweep.records).deepEqual([
        { path: '/x/old', kind: 'trash', result: { outcome: 'purged', entry: entryOf('old', 8 * DAY) } },
      ]);
    });

    it('should report a purge that failed and carry on', async () => {
      // Arrange
      const { trash, guard } = guardOf();
      trash.entries.push(entryOf('old', 8 * DAY));
      trash.failPurge = true;

      // Act
      const sweep = await guard.sweep();

      // Assert
      should(sweep.records[0]!.result).containEql({ outcome: 'purge-failed', error: 'purge failed' });
    });

    it('should purge nothing, and still sweep folders, when the trash cannot be listed', async () => {
      // Arrange
      const { folders, trash, guard } = guardOf();
      trash.failList = true;
      folders.work = [folder()];

      // Act
      const sweep = await guard.sweep();

      // Assert
      should(trash.purged).deepEqual([]);
      should(trash.moved).have.length(1);
      should(sweep.records[0]).deepEqual({
        path: '(trash)',
        kind: 'trash',
        result: { outcome: 'failed', error: 'trash unreadable' },
      });
    });

    it('should not purge a folder it trashed in the same sweep', async () => {
      // Arrange
      const { folders, trash, guard } = guardOf();
      folders.work = [folder()];

      // Act
      await guard.sweep();

      // Assert
      should(trash.purged).deepEqual([]);
    });

    it('should restore through the trash', async () => {
      // Arrange
      const { trash, guard } = guardOf();
      trash.restoreAnswer = 'path-taken';

      // Act / Assert
      should(await guard.restore('t1')).equal('path-taken');
      should(trash.restoredId).equal('t1');
    });
  });

  describe('holding new starts', () => {
    it.each([
      [0.04, true],
      [0.07, false],
      [0.5, false],
      [undefined, false],
    ])('should answer %s free with held = %s', async (free, held) => {
      // Arrange
      const { folders, guard } = guardOf();
      folders.free = free;

      // Act / Assert
      should(await guard.startsHeld()).equal(held);
    });
  });
});
