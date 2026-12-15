import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretRecord } from '../../../../contract/index.ts';
import { T0 } from '../../../../contract/testing/index.ts';
import { FerretsService, type FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';

const record: FerretRecord = {
  format: 1,
  id: 'f1' as FerretId,
  name: 'fern',
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  folder: '/home/owner/work/project',
  state: 'working',
  createdAt: T0,
  stateAt: T0,
};

/** The service with only the seams `workFolder` reads; nothing else may be reached. */
const service = (realPath?: (ferret: FerretId, folder: string) => Promise<string | undefined>) =>
  new FerretsService(new FerretRegistry([record]), new FerretTokenDirectory(), {
    ready: async () => undefined,
    ...(realPath === undefined ? {} : { realPath }),
  } as unknown as FerretsPorts);

describe('a ferret’s work folder (Accounts’ sign-in ordering)', () => {
  test('a recorded folder that is still its own real path is answered', async () => {
    const asked: string[] = [];
    const answer = await service(async (ferret, folder) => {
      asked.push(`${ferret} ${folder}`);
      return folder;
    }).workFolder(record.id);
    expect(answer).toEqual({ folder: '/home/owner/work/project' });
    // The ferret travels with the question: its own work root decides, never another ferret's.
    expect(asked).toEqual(['f1 /home/owner/work/project']);
  });

  test('a folder swapped for a symlink elsewhere, or one that cannot be resolved, answers nothing', async () => {
    expect(await service(async () => '/home/owner/other').workFolder(record.id)).toBeUndefined();
    expect(await service(async () => undefined).workFolder(record.id)).toBeUndefined();
    expect(
      await service(async () => {
        throw new Error('ENOENT');
      }).workFolder(record.id),
    ).toBeUndefined();
  });

  test('an unknown ferret, or no real-path seam bound, answers nothing', async () => {
    expect(await service(async (_ferret, folder) => folder).workFolder('nobody' as FerretId)).toBeUndefined();
    expect(await service().workFolder(record.id)).toBeUndefined();
  });
});

describe('a ferret’s work branch (the live strip on its screen)', () => {
  const folder = '/home/owner/work/project';
  const withSeams = (readWorkText?: (ferret: FerretId, path: string, limit: number) => Promise<string | undefined>) =>
    new FerretsService(new FerretRegistry([record]), new FerretTokenDirectory(), {
      ready: async () => undefined,
      realPath: async (_ferret: FerretId, real: string) => real,
      ...(readWorkText === undefined ? {} : { readWorkText }),
    } as unknown as FerretsPorts);

  test('the branch is read as text from its own folder, asking for at most 4 KiB, for that ferret', async () => {
    const asked: string[] = [];
    const answer = await withSeams(async (ferret, path, limit) => {
      asked.push(`${ferret} ${path} ${String(limit)}`);
      return path === `${folder}/.git/HEAD` ? 'ref: refs/heads/feat/x\n' : undefined;
    }).workBranch(record.id);
    expect(answer).toEqual({ state: 'branch', branch: 'feat/x' });
    expect(asked).toEqual([`f1 ${folder}/.git/HEAD 4096`]);
  });

  test('a folder that is not a checkout reads as not-git', async () => {
    expect(await withSeams(async () => undefined).workBranch(record.id)).toEqual({ state: 'not-git' });
  });

  test('no placeable folder, an unknown ferret or no text reader bound answers nothing', async () => {
    const read = async () => 'ref: refs/heads/x';
    expect(await withSeams(read).workBranch('nobody' as FerretId)).toBeUndefined();
    expect(await withSeams().workBranch(record.id)).toBeUndefined();
    const swapped = new FerretsService(new FerretRegistry([record]), new FerretTokenDirectory(), {
      ready: async () => undefined,
      realPath: async () => '/home/owner/other',
      readWorkText: read,
    } as unknown as FerretsPorts);
    expect(await swapped.workBranch(record.id)).toBeUndefined();
  });
});
