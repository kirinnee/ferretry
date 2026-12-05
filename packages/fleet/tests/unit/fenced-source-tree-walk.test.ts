import { describe, it, setSystemTime } from 'bun:test';
import should from 'should';
import { resolveSourceFence, type SourceFence } from '../../src/adapters/fenced-source.ts';
import type { FileIdentity } from '../../src/lib/state-home-guard.ts';
import { FakeGuardDisk } from './fake-guard-disk.ts';

/**
 * A pinned credential tree is walked on every resolve, and a fleet read resolves once per component — so a codex
 * credential's plugin cache (thousands of files) cost tens of thousands of stats per read. A folder whose stamp has
 * not moved since the last resolve is not listed and its files are not stat'ed again; anything that could change
 * which inode a name points at moves that stamp, so the pins stay exactly what a full walk finds.
 */

const HOME = '/home/me/.ferretry';
const TREE = `${HOME}/fleet/credentials`;
const SECOND = 1_000_000_000n;
/** When every folder not touched by a test last changed: an hour before the test file loaded. */
const SETTLED_AT = BigInt(Date.now()) * 1_000_000n - 3600n * SECOND;

/** The fake disk, with folder timestamps the test sets and a count of every stat. */
class StampedDisk extends FakeGuardDisk {
  readonly stats: string[] = [];
  /** Each folder's modified/changed time; a folder not named here last changed an hour ago. */
  readonly times = new Map<string, bigint>();
  /** The mount table `mounts()` answers; `undefined` is a disk that cannot read one. */
  table: string | undefined = 'one mount';
  /** Runs on each `mounts()` read: a mount landing between two of them. */
  onMounts: (() => void) | undefined;

  mounts(): string | undefined {
    const table = this.table;
    this.onMounts?.();
    return table;
  }

  override async identity(path: string): Promise<FileIdentity | undefined> {
    this.stats.push(path);
    const entry = await super.identity(path);
    if (entry?.kind !== 'directory') return entry;
    const at = this.times.get(path) ?? SETTLED_AT;
    return { ...entry, modified: at, changed: at };
  }

  /** Marks a folder changed `ago` seconds back. */
  touch(path: string, ago = 60n): void {
    this.times.set(path, BigInt(Date.now()) * 1_000_000n - ago * SECOND);
  }
}

function machine(): StampedDisk {
  const disk = new StampedDisk();
  for (const folder of ['/home', '/home/me', HOME, `${HOME}/fleet`, TREE, `${TREE}/codex`, `${TREE}/codex/.tmp`])
    disk.dir(folder);
  disk.file(`${TREE}/codex/auth.json`, 2, '{}');
  for (let i = 0; i < 20; i += 1) disk.file(`${TREE}/codex/.tmp/plugin-${i}`, 1, 'x');
  return disk;
}

const fenceOf = (): SourceFence => ({ homes: [HOME], open: [], pinnedTrees: [TREE] });

const places = async (fence: SourceFence, disk: StampedDisk): Promise<string[]> =>
  (await resolveSourceFence(fence, disk)).homes.pinned.map(pin => pin.place).sort();

const filesStated = (disk: StampedDisk): string[] => disk.stats.filter(path => path.includes('plugin-'));

describe('a pinned credential tree', () => {
  it('should not stat the files of a folder that has not changed since the last resolve', async () => {
    // Arrange
    const disk = machine();
    const fence = fenceOf();
    const first = await places(fence, disk);
    disk.stats.length = 0;

    // Act
    const second = await places(fence, disk);

    // Assert
    should(second).eql(first);
    should(first).containEql(`${TREE}/codex/.tmp/plugin-19`);
    should(filesStated(disk)).eql([]);
  });

  it('should pin a file added to a nested folder whose parent did not change', async () => {
    // Arrange
    const disk = machine();
    const fence = fenceOf();
    await places(fence, disk);
    disk.file(`${TREE}/codex/.tmp/new-token`, 1, 'y');
    disk.touch(`${TREE}/codex/.tmp`);

    // Act
    const pins = await places(fence, disk);

    // Assert
    should(pins).containEql(`${TREE}/codex/.tmp/new-token`);
  });

  it('should pin the new file when a name is renamed over an old one', async () => {
    // Arrange
    const disk = machine();
    const fence = fenceOf();
    await places(fence, disk);
    disk.file(`${TREE}/codex/auth.json.tmp`, 3, '{1}');
    disk.move(`${TREE}/codex/auth.json.tmp`, `${TREE}/codex/auth.json`);
    disk.touch(`${TREE}/codex`);
    const fresh = await disk.identity(`${TREE}/codex/auth.json`);

    // Act
    const pins = (await resolveSourceFence(fence, disk)).homes.pinned;

    // Assert
    should(pins.some(pin => pin.inode === fresh?.inode && pin.place === `${TREE}/codex/auth.json`)).be.true();
  });

  it('should list a folder again while it changed too recently for its stamp to be trusted', async () => {
    // Arrange: the folder changed a moment ago, and a name lands in the same clock tick (its stamp stays put).
    const disk = machine();
    const fence = fenceOf();
    disk.touch(`${TREE}/codex/.tmp`, 0n);
    await places(fence, disk);
    disk.file(`${TREE}/codex/.tmp/same-tick`, 1, 'z');

    // Act
    const pins = await places(fence, disk);

    // Assert
    should(pins).containEql(`${TREE}/codex/.tmp/same-tick`);
  });

  it('should stat every file again once the mount table changed, as a mount over one file does', async () => {
    // Arrange
    const disk = machine();
    const fence = fenceOf();
    await places(fence, disk);
    disk.table = 'one mount, and a file bound over plugin-3';
    disk.stats.length = 0;

    // Act
    await places(fence, disk);

    // Assert
    should(filesStated(disk)).have.length(20);
  });

  it('should walk again in full when a mount lands during the walk', async () => {
    // Arrange
    const disk = machine();
    const fence = fenceOf();
    await places(fence, disk);
    disk.stats.length = 0;
    let reads = 0;
    disk.onMounts = () => {
      reads += 1;
      if (reads === 1) disk.table = 'a mount that landed mid-walk';
    };

    // Act
    await places(fence, disk);

    // Assert
    should(filesStated(disk)).have.length(20);
  });

  it('should not reuse a listing on a disk that cannot read its mount table', async () => {
    // Arrange
    const disk = machine();
    disk.table = undefined;
    const fence = fenceOf();
    await places(fence, disk);
    disk.stats.length = 0;

    // Act
    await places(fence, disk);

    // Assert
    should(filesStated(disk)).have.length(20);
  });

  it('should read a listing again in full once it is a minute old, however still its folder stood', async () => {
    // Arrange: a mount that came and went during a listing could have left a wrong identity in it.
    const disk = machine();
    const fence = fenceOf();
    await places(fence, disk);
    disk.stats.length = 0;
    setSystemTime(new Date(Date.now() + 61_000));

    try {
      // Act
      await places(fence, disk);

      // Assert
      should(filesStated(disk)).have.length(20);
    } finally {
      setSystemTime();
    }
  });
  it('should walk every time on a disk that reports no timestamps', async () => {
    // Arrange
    const disk = new FakeGuardDisk();
    for (const folder of ['/home', '/home/me', HOME, `${HOME}/fleet`, TREE]) disk.dir(folder);
    disk.file(`${TREE}/auth.json`, 2, '{}');
    const fence = fenceOf();
    await resolveSourceFence(fence, disk);
    disk.file(`${TREE}/second.json`, 2, '{}');

    // Act
    const pins = (await resolveSourceFence(fence, disk)).homes.pinned.map(pin => pin.place);

    // Assert
    should(pins).containEql(`${TREE}/second.json`);
  });
});

describe('the node disk, synchronously', () => {
  it('should identify an entry exactly as its awaited identity does, and nothing where nothing is', async () => {
    // Arrange
    const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { NodeGuardDisk } = await import('../../src/adapters/node-guard-disk.ts');
    const folder = mkdtempSync(`${tmpdir()}/fence-walk-`);
    writeFileSync(`${folder}/auth.json`, '{}');
    const disk = new NodeGuardDisk();

    try {
      // Act
      const sync = disk.identitySync(`${folder}/auth.json`);
      const awaited = await disk.identity(`${folder}/auth.json`);

      // Assert
      should(sync).eql(awaited);
      should(disk.identitySync(`${folder}/missing`)).be.undefined();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
