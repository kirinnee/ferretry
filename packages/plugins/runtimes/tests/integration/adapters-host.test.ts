/**
 * The small file adapters over the seams in `daemon/adapters/ports.ts`, run against a temp directory this test made
 * (a stand-in for the kernel's host). Nothing here reads a real home.
 */
import { afterEach, describe, it } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import should from 'should';
import {
  documentRevision,
  readConfigAccountDocument,
  readDeclaredAccountModel,
  runtimeFileMoves,
  sessionStatusOf,
} from '../../daemon/adapters/account-model-files.ts';
import { readFleetManifest } from '../../daemon/adapters/manifest-file.ts';
import { type ConfigFilesPort, refusedHostFiles } from '../../daemon/adapters/ports.ts';
import { RuntimeAwareAccountInventory, RuntimeIdsFile } from '../../daemon/adapters/runtime-ids-file.ts';
import { RuntimeSessionRecords } from '../../daemon/adapters/runtime-session-records.ts';
import {
  MAX_FOLDER_DEPTH,
  MAX_FOLDER_ENTRIES,
  MAX_FOLDER_FILES,
  MAX_FOLDER_TOTAL_BYTES,
  readTextFolder,
  skillItemsIn,
} from '../../daemon/adapters/setup-files.ts';
import { ABSENT_DOCUMENT_REVISION } from '../../daemon/lib/provisioning.ts';
import { nodeHostFiles } from './support/node-host.ts';

const created: string[] = [];
afterEach(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function temp(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'fy-adapters-'));
  created.push(dir);
  return dir;
}

async function put(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

describe('the refused seams', () => {
  it('should refuse a host file read with a sentence that names what is missing, never reading the disk', async () => {
    // Act
    const act = refusedHostFiles.readText('/anywhere');

    // Assert
    await should(act).be.rejectedWith(/the host's files is not available to the Runtimes plugin yet/u);
  });
});

describe('the fleet manifest reader', () => {
  it('should answer nothing when no apply has published a manifest', async () => {
    // Arrange
    const root = await temp();

    // Act
    const found = await readFleetManifest(nodeHostFiles, path.join(root, 'manifest.json'));

    // Assert
    should(found).be.undefined();
  });

  it('should refuse text that is not JSON with a retryable sentence, naming the file', async () => {
    // Arrange
    const file = path.join(await temp(), 'manifest.json');
    await put(file, '{nope');

    // Act
    const act = readFleetManifest(nodeHostFiles, file);

    // Assert
    await should(act).be.rejectedWith(new RegExp(`^The fleet manifest at ${file} could not be read\\.`, 'u'));
  });

  it('should refuse JSON that is not a manifest with a retryable sentence', async () => {
    // Arrange
    const file = path.join(await temp(), 'manifest.json');
    await put(file, '{"version":1}');

    // Act
    const act = readFleetManifest(nodeHostFiles, file);

    // Assert
    await should(act).be.rejectedWith(new RegExp(`^The fleet manifest at ${file} could not be read\\.`, 'u'));
  });

  it('should read a manifest', async () => {
    // Arrange
    const file = path.join(await temp(), 'manifest.json');
    await put(
      file,
      JSON.stringify({ version: 1, generatedAt: '2026-11-07T00:00:00.000Z', accounts: [], runtimes: [] }),
    );

    // Act
    const found = await readFleetManifest(nodeHostFiles, file);

    // Assert
    should(found?.accounts).deepEqual([]);
  });
});

describe('ids.json', () => {
  it('should answer nothing when the file is absent', async () => {
    // Arrange
    const file = path.join(await temp(), 'ids.json');

    // Act / Assert
    should(await new RuntimeIdsFile(nodeHostFiles, file).ids()).be.undefined();
  });

  it('should throw, naming the file, when it exists and cannot be read', async () => {
    // Arrange
    const file = path.join(await temp(), 'ids.json');
    await put(file, 'not json');

    // Act
    const act = new RuntimeIdsFile(nodeHostFiles, file).ids();

    // Assert
    await should(act).be.rejectedWith(new RegExp(`${file.replaceAll('.', '\\.')} could not be read`, 'u'));
  });

  it('should read an empty set of runtimes', async () => {
    // Arrange
    const file = path.join(await temp(), 'ids.json');
    await put(file, JSON.stringify({ version: 1, runtimes: {} }));

    // Act
    const ids = await new RuntimeIdsFile(nodeHostFiles, file).ids();

    // Assert
    should(ids).deepEqual({ version: 1, runtimes: {} });
  });
});

describe('the runtime-aware account inventory', () => {
  it('should answer the accounts of its inventory and the ids read from the real ids.json beside them', async () => {
    // Arrange
    const file = path.join(await temp(), 'ids.json');
    await put(file, JSON.stringify({ version: 1, runtimes: {} }));
    const inventory = new RuntimeAwareAccountInventory(
      { accounts: async () => ['one', 'two'] },
      new RuntimeIdsFile(nodeHostFiles, file),
    );

    // Act
    const accounts = await inventory.accounts();
    const ids = await inventory.ids();

    // Assert
    should(accounts).deepEqual(['one', 'two']);
    should(ids).deepEqual({ version: 1, runtimes: {} });
  });
});

describe('runtime session records', () => {
  const rename = { from: 'old', to: 'new', fromWrapper: '/old', toWrapper: '/new' };

  it('should read the records through the Ferrets port, a ferret state read as the status a session had', async () => {
    // Arrange
    const records = new RuntimeSessionRecords({
      runtimeRecords: async () => [
        {
          id: ferretId('one'),
          name: 'First',
          harness: 'claude',
          agent: 'work',
          executable: '/bin/work',
          state: 'working',
        },
        { id: ferretId('two'), name: 'Second', harness: 'codex', agent: 'play', state: 'stopped' },
        { id: ferretId('three'), name: 'Third', harness: 'claude', agent: 'play', state: 'idle' },
        { id: ferretId('four'), name: 'Fourth', harness: 'claude', agent: 'play', state: 'starting' },
      ],
      repointRuntime: async () => 0,
    });

    // Act
    const found = await records.sessionRecords();

    // Assert
    should(found).deepEqual([
      { id: 'one', name: 'First', harness: 'claude', agent: 'work', executable: '/bin/work', status: 'running' },
      { id: 'two', name: 'Second', harness: 'codex', agent: 'play', status: 'stopped' },
      { id: 'three', name: 'Third', harness: 'claude', agent: 'play', status: 'waiting' },
      { id: 'four', name: 'Fourth', harness: 'claude', agent: 'play', status: 'starting' },
    ]);
  });

  it('should hand a rename to Ferrets as it came and answer how many ferrets moved', async () => {
    // Arrange
    const heard: unknown[] = [];
    const records = new RuntimeSessionRecords({
      runtimeRecords: async () => [],
      repointRuntime: async asked => {
        heard.push(asked);
        return 3;
      },
    });

    // Act
    const moved = await records.renameSessions(rename);

    // Assert
    should(moved).equal(3);
    should(heard).deepEqual([rename]);
  });

  it('should let a Ferrets failure reach the caller, which the catalog service answers by not failing the rename', async () => {
    // Arrange
    const records = new RuntimeSessionRecords({
      runtimeRecords: async () => {
        throw new Error('ferrets is not ready');
      },
      repointRuntime: async () => {
        throw new Error('ferrets is not ready');
      },
    });

    // Act and assert
    await records.sessionRecords().then(
      () => should.fail('read should have failed', 'rejection'),
      (error: unknown) => should((error as Error).message).equal('ferrets is not ready'),
    );
    await records.renameSessions(rename).then(
      () => should.fail('rename should have failed', 'rejection'),
      (error: unknown) => should((error as Error).message).equal('ferrets is not ready'),
    );
  });
});

describe('reading folders as text', () => {
  it('should read regular files relative to the folder, and skip links, version control and big files by name', async () => {
    // Arrange
    const root = await temp();
    await put(path.join(root, 'a.md'), 'alpha');
    await put(path.join(root, 'nested/b.md'), 'beta');
    await put(path.join(root, '.git/config'), 'ignored');
    await put(path.join(root, 'big.md'), 'x'.repeat(256 * 1024 + 1));
    await symlink(path.join(root, 'a.md'), path.join(root, 'link.md'));

    // Act
    const reading = await readTextFolder(nodeHostFiles, root);

    // Assert
    should(reading.files).deepEqual([
      { path: 'a.md', content: 'alpha' },
      { path: 'nested/b.md', content: 'beta' },
    ]);
    should(reading.skipped).deepEqual([
      { path: 'big.md', reason: 'it is too large' },
      { path: 'link.md', reason: 'it is a link or a special file' },
    ]);
  });

  it('should read a folder that does not exist as empty', async () => {
    // Arrange
    const root = await temp();

    // Act
    const reading = await readTextFolder(nodeHostFiles, path.join(root, 'missing'));

    // Assert
    should(reading).deepEqual({ files: [], skipped: [] });
  });

  it('should take no more files than the limit and name the rest', async () => {
    // Arrange
    const root = await temp();
    for (let index = 0; index < MAX_FOLDER_FILES + 1; index += 1)
      await put(path.join(root, `f${String(index).padStart(4, '0')}`), 'x');

    // Act
    const reading = await readTextFolder(nodeHostFiles, root);

    // Assert
    should(reading.files.length).equal(MAX_FOLDER_FILES);
    should(reading.skipped).deepEqual([
      { path: `f${String(MAX_FOLDER_FILES).padStart(4, '0')}`, reason: 'the folder has too many files' },
    ]);
  });

  it('should take no more than the total byte limit and name the rest', async () => {
    // Arrange — each file is under the per-file cap; together they are over the total.
    const root = await temp();
    const each = 256 * 1024;
    const count = MAX_FOLDER_TOTAL_BYTES / each + 2;
    for (let index = 0; index < count; index += 1)
      await put(path.join(root, `f${String(index).padStart(2, '0')}`), 'x'.repeat(each));

    // Act
    const reading = await readTextFolder(nodeHostFiles, root);

    // Assert
    should(reading.files.length).equal(MAX_FOLDER_TOTAL_BYTES / each);
    should(reading.skipped.map(item => item.reason)).deepEqual([
      'the folder is larger than an import takes',
      'the folder is larger than an import takes',
    ]);
  });

  it('should charge what was READ, not what the listing said, so a file that grew after it is still held to the total', async () => {
    // Arrange — the listing says every file is empty; the files really are as large as the per-file cap allows.
    const root = await temp();
    const each = 256 * 1024;
    const count = MAX_FOLDER_TOTAL_BYTES / each + 1;
    for (let index = 0; index < count; index += 1)
      await put(path.join(root, `f${String(index).padStart(2, '0')}`), 'x'.repeat(each));
    const understated = {
      ...nodeHostFiles,
      lstat: async (file: string) => {
        const found = await nodeHostFiles.lstat(file);
        return found?.kind === 'file' ? { ...found, size: 0 } : found;
      },
    };

    // Act
    const reading = await readTextFolder(understated, root);

    // Assert
    should(reading.files.length).equal(MAX_FOLDER_TOTAL_BYTES / each);
    should(reading.skipped.map(item => item.reason)).deepEqual(['the folder is larger than an import takes']);
  });

  it('should enter no folder nested deeper than the depth limit and name it', async () => {
    // Arrange
    const root = await temp();
    await put(path.join(root, 'top.md'), 'top');
    const chain = Array.from({ length: MAX_FOLDER_DEPTH + 20 }, (_, index) => `d${String(index)}`);
    await put(path.join(root, ...chain, 'deep.md'), 'deep');

    // Act
    const reading = await readTextFolder(nodeHostFiles, root);

    // Assert
    should(reading.files.map(file => file.path)).deepEqual(['top.md']);
    should(reading.skipped).deepEqual([
      { path: chain.slice(0, MAX_FOLDER_DEPTH + 1).join('/'), reason: 'it is nested too deep' },
    ]);
  });

  it('should look at no more names than the entry limit, say so once, and stop', async () => {
    // Arrange — a folder wider than the limit, over a host that counts every look.
    let looks = 0;
    const names = Array.from({ length: MAX_FOLDER_ENTRIES + 50 }, (_, index) => `f${String(index).padStart(5, '0')}`);
    const host = {
      list: async () => names,
      lstat: async () => {
        looks += 1;
        return { kind: 'file' as const, size: 1 };
      },
      readBytes: async () => new Uint8Array([120]),
    };

    // Act
    const reading = await readTextFolder(host, '/anywhere');

    // Assert
    should(looks).equal(MAX_FOLDER_ENTRIES);
    should(reading.skipped.filter(item => item.reason === 'the folder has too many entries to read')).have.length(1);
  });

  it('should read at most one byte past the file cap, and skip a file that grew after it was looked at', async () => {
    // Arrange — the listing said 10 bytes; the file is a gigabyte by the time it is read. A real read stops at its limit.
    const limits: (number | undefined)[] = [];
    const host = {
      list: async () => ['grown.md'],
      lstat: async () => ({ kind: 'file' as const, size: 10 }),
      readBytes: async (_path: string, limit?: number) => {
        limits.push(limit);
        return new Uint8Array(Math.min(limit ?? 1_000_000_000, 1_000_000_000));
      },
    };

    // Act
    const reading = await readTextFolder(host, '/anywhere');

    // Assert
    should(limits).deepEqual([256 * 1024 + 1]);
    should(reading).deepEqual({ files: [], skipped: [{ path: 'grown.md', reason: 'it is too large' }] });
  });

  it('should charge the bytes it read against the total, not the size the listing gave', async () => {
    // Arrange — every file lists as 1 byte and reads as the per-file cap, so the total is reached by what was read.
    const each = 256 * 1024;
    const names = Array.from(
      { length: MAX_FOLDER_TOTAL_BYTES / each + 3 },
      (_, index) => `f${String(index).padStart(2, '0')}`,
    );
    const host = {
      list: async () => names,
      lstat: async () => ({ kind: 'file' as const, size: 1 }),
      readBytes: async () => new Uint8Array(each).fill(120),
    };

    // Act
    const reading = await readTextFolder(host, '/anywhere');

    // Assert
    should(reading.files).have.length(MAX_FOLDER_TOTAL_BYTES / each);
    should(reading.skipped.map(item => item.reason)).deepEqual(
      Array(3).fill('the folder is larger than an import takes'),
    );
  });

  it('should list a skills store as its item folders, sorted, hidden ones left out', async () => {
    // Arrange
    const root = await temp();
    await put(path.join(root, 'zeta/SKILL.md'), 'z');
    await put(path.join(root, 'alpha/SKILL.md'), 'a');
    await put(path.join(root, '.hidden/SKILL.md'), 'h');
    await put(path.join(root, 'stray-file'), 's');

    // Act / Assert
    should(await skillItemsIn(nodeHostFiles, root)).deepEqual(['alpha', 'zeta']);
    should(await skillItemsIn(nodeHostFiles, path.join(root, 'none'))).deepEqual([]);
  });
});

describe('the account model files', () => {
  it('should give a document its sha256, or the absent sentinel', async () => {
    // Arrange
    const root = await temp();
    await put(path.join(root, 'doc'), 'hello');

    // Act / Assert
    should(await documentRevision(nodeHostFiles, path.join(root, 'doc'))).equal(
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    );
    should(await documentRevision(nodeHostFiles, path.join(root, 'none'))).equal(ABSENT_DOCUMENT_REVISION);
  });

  it('should name a renamed runtime file new path to old path, under runtimes/', () => {
    // Act / Assert
    should([...runtimeFileMoves({ from: 'old', to: 'new' })]).deepEqual([['runtimes/new.yaml', 'runtimes/old.yaml']]);
    should(runtimeFileMoves(undefined).size).equal(0);
  });

  it('should read only a status a session state document can say', () => {
    // Act / Assert
    should(sessionStatusOf({ status: 'running' })).equal('running');
    should(sessionStatusOf({ status: 'bogus' })).be.undefined();
    should(sessionStatusOf(null)).be.undefined();
  });

  const fake = (fleetFiles: number): ConfigFilesPort<{ readonly marker: string }> => {
    const load = {
      evaluation: { fleetFiles, fleetRevision: 'rev-1', effective: { model: { marker: 'now' } } },
      files: {},
      unreadable: [],
      stoodInLogins: [],
    };
    return {
      inEffect: async () => load,
      load: async () => load,
      editsFor: (_load, next, moved) => [
        {
          path: 'runtimes/new.yaml',
          content: `marker: ${next.marker}\n`,
          expect: `moved:${[...moved.values()].join(',')}`,
        },
        { path: 'runtimes/gone.yaml', content: undefined, expect: 'etag-2' },
      ],
      mentionsRenamed: (_load, rename) => [{ path: 'warden.yaml', content: `to: ${rename.to}\n`, expect: 'etag-3' }],
    };
  };

  it('should report a machine with no fleet files as none, and one with files as present', async () => {
    // Act
    const none = await readConfigAccountDocument(fake(0) as never, { configDirectory: '/h/config' });
    const present = await readConfigAccountDocument(fake(2) as never, { configDirectory: '/h/config' });

    // Assert
    should(none.format).equal('none');
    should(present.format).equal('present');
    should(present.revision).equal('rev-1');
    should(await readDeclaredAccountModel(fake(0) as never, { configDirectory: '/h/config' })).be.undefined();
  });

  it('should compose documents under the config directory, private, removing a file the model drops', async () => {
    // Arrange
    const reading = await readConfigAccountDocument(fake(1) as never, { configDirectory: '/h/config' });

    // Act
    const documents = reading.documents({ marker: 'next' } as never, { from: 'old', to: 'new' });

    // Assert
    should(documents).deepEqual([
      {
        path: '/h/config/runtimes/new.yaml',
        content: 'marker: next\n',
        mode: 0o600,
        expect: 'moved:runtimes/old.yaml',
      },
      { path: '/h/config/runtimes/gone.yaml', content: '', mode: 0o600, expect: 'etag-2', remove: true },
      { path: '/h/config/warden.yaml', content: 'to: new\n', mode: 0o600, expect: 'etag-3' },
    ]);
  });
});
