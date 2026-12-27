/**
 * The copy's service over stand-ins (no disk, no git): what the placement says, when a press is refused with the new answer, the order
 * of a press (account linked, key made, then copies one at a time), a refused key stopping the rest, one failure not stopping the others,
 * the queue's top, Cancel, GitHub renaming a repository in the middle, and the words after a restart. The folder work itself is in
 * tests/integration/copy-disk.test.ts with a real git.
 */
import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import type { FolderGate } from '@ferretry/plugin-projects/contract';
import {
  GIT_COPY_CODES,
  GIT_COPY_MAX_QUEUED,
  GIT_COPY_WORDS,
  type GitAccount,
  type GitAccountId,
  type GitCopyAnswer,
  type GitRepository,
} from '../../contract/index.ts';
import type { CopyDisk, CopyEnd, CopyRun } from '../../daemon/features/copy/disk.ts';
import { CopyService } from '../../daemon/features/copy/service.ts';

const ANNA = 'github-1' as GitAccountId;
const BEN = 'github-2' as GitAccountId;
const account = (id: GitAccountId, login: string): GitAccount =>
  ({
    id,
    provider: 'github',
    host: 'github.com',
    hostUserId: id.slice(7),
    login,
    scopes: [],
    keys: {},
    createdAt: '2026-12-27T08:00:00.000Z',
  }) as unknown as GitAccount;
const repo = (id: number, name: string, owner = 'octo-fake', sizeKb = 10): GitRepository => ({
  id,
  owner,
  name,
  private: false,
  fork: false,
  archived: false,
  pushedAt: null,
  defaultBranch: 'main',
  address: `https://github.com/${owner}/${name}`,
  affiliation: 'owner',
  sizeKb,
});

const PROJECT = '11111111-1111-4111-8111-111111111111';

interface Options {
  names?: string[];
  repos?: GitRepository[];
  accounts?: string[];
  platform?: NodeJS.Platform;
  ends?: Record<string, CopyEnd | (() => Promise<CopyEnd>)>;
  keyFails?: boolean;
  free?: number;
  githubNow?: Record<number, { owner: string; name: string } | 404>;
  folder?: string;
}

function world(options: Options = {}) {
  const names = options.names ?? [];
  const folder = options.folder ?? '/home/anna/work';
  const accounts = new Map([
    [ANNA, account(ANNA, 'anna')],
    [BEN, account(BEN, 'ben')],
  ]);
  const list = options.repos ?? [repo(1, 'timetable'), repo(2, 'garden')];
  const project = { id: PROJECT, name: 'work', path: folder, accounts: options.accounts, repos: [], extraRepos: [] };
  const linked: string[][] = [];
  const adopted: { path: string; account?: string }[] = [];
  const keyCalls: string[] = [];
  const ran: CopyRun[] = [];
  const gate: FolderGate = {
    verdict: async () => undefined,
    open: async path => ({
      ok: true,
      folder: {
        real: path,
        entries: async () => ({ entries: names.map(name => ({ name, kind: 'directory' as const })), more: false }),
        lookup: async name => (names.includes(name) ? 'present' : 'missing'),
        device: async () => '1',
        close: async () => undefined,
      },
    }),
  };
  const endFor = async (run: CopyRun): Promise<CopyEnd> => {
    ran.push(run);
    const programmed = options.ends?.[run.address.split('/').pop()?.replace('.git', '') ?? ''];
    if (programmed === undefined) return { kind: 'here', path: `${run.base}/${run.name}`, words: GIT_COPY_WORDS.here };
    return typeof programmed === 'function' ? await programmed() : programmed;
  };
  const disk = { ownFolder: endFor, straightIn: endFor, resume: endFor } as unknown as CopyDisk;
  let counter = 0;
  const service = new CopyService({
    accounts: {
      find: async id => accounts.get(id),
      api: async (_id, call) => {
        const id = Number(call.path.split('/').pop());
        const now = options.githubNow?.[id];
        if (now === 404) throw new ApiError(404, 'not found', 'x');
        const found = now ?? list.find(each => each.id === id);
        return { status: 200, body: { name: found?.name, owner: { login: found?.owner } }, headers: {} };
      },
    },
    repositories: {
      read: async id => ({
        account: id,
        login: 'anna',
        repositories: list,
        complete: true,
        limit: 1000,
        search: false,
        readAt: '2026-12-27T08:00:00.000Z',
        organisations: [],
      }),
    },
    projects: {
      find: async id => (id === PROJECT ? (project as never) : undefined),
      list: async () => [project as never],
      folderGate: async () => gate,
      setAccounts: async (_id, next) => {
        linked.push([...next]);
        (project as { accounts?: string[] }).accounts = [...next];
        return { ok: true, value: project as never };
      },
      adoptCopy: async (_id, copied) => {
        adopted.push(copied);
        return { ok: true, value: project as never };
      },
    },
    keyKit: async (_account, _project) => {
      keyCalls.push('kit');
      if (options.keyFails === true) throw new Error('no key');
      return { socket: '/s', publicKeyFile: '/p', knownHosts: '/k', auth: true, signing: false };
    },
    keyPresent: async () => false,
    loginOf: async id => accounts.get(id as GitAccountId)?.login,
    freeKb: async () => options.free,
    platform: options.platform ?? 'linux',
    disk,
    newId: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`,
    now: () => 1_000_000,
  });
  const outside = async () => undefined;
  const placement = async (ids: number[], extra: Record<string, unknown> = {}) =>
    await service.placement(ANNA, { project: PROJECT, ids, ...extra }, outside);
  /** Presses with exactly the placement just shown. */
  const press = async (ids: number[], extra: Record<string, unknown> = {}): Promise<GitCopyAnswer> =>
    await service.copy(ANNA, { project: PROJECT, ids, ...extra, placement: await placement(ids, extra) }, outside);
  const settled = async (): Promise<GitCopyAnswer> => {
    for (let n = 0; n < 200; n += 1) {
      const answer = await service.read(ANNA, PROJECT, outside);
      if (!answer.jobs.some(job => job.state === 'next' || job.state === 'copying')) return answer;
      await new Promise(done => setTimeout(done, 5));
    }
    throw new Error('copies did not settle');
  };
  return { service, project, linked, adopted, keyCalls, ran, placement, press, settled, outside };
}

describe('the placement', () => {
  test('an own folder per repository; a taken name is changed to owner-name and said', async () => {
    const w = world({ names: ['timetable'] });
    const answer = await w.placement([1, 2]);
    expect(answer.mode).toBe('own-folder');
    expect(answer.rows[0]).toMatchObject({ id: 1, folderName: 'octo-fake-timetable', renamed: true });
    expect(answer.rows[1]).toMatchObject({ id: 2, folderName: 'garden', path: '/home/anna/work/garden' });
    expect(answer.facts.taken).toEqual(['timetable']);
  });
  test('two ticked with one name settle their names over both', async () => {
    const w = world({ repos: [repo(1, 'app', 'anna'), repo(2, 'app', 'ben')] });
    const rows = (await w.placement([1, 2])).rows;
    expect(rows.map(row => row.folderName)).toEqual(['app', 'ben-app']);
  });
  test('an EMPTY folder named like the single ticked repository is straight in; a lone .DS_Store still counts as empty', async () => {
    const w = world({ folder: '/home/anna/timetable', names: ['.DS_Store'] });
    expect((await w.placement([1])).mode).toBe('straight-in');
    const more = world({ folder: '/home/anna/timetable', names: ['.DS_Store'] });
    expect((await more.placement([1], { alsoTicked: 1 })).mode).toBe('own-folder');
    expect((await more.placement([1, 2])).mode).toBe('own-folder');
  });
  test('a folder with something in it, a .git, or another name is own folder; a Mac is own folder', async () => {
    expect((await world({ folder: '/home/anna/timetable', names: ['x'] }).placement([1])).mode).toBe('own-folder');
    expect((await world({ folder: '/home/anna/timetable', names: ['.git'] }).placement([1])).mode).toBe('own-folder');
    expect((await world({ folder: '/home/anna/other' }).placement([1])).mode).toBe('own-folder');
    expect((await world({ folder: '/home/anna/timetable', platform: 'darwin' }).placement([1])).mode).toBe(
      'own-folder',
    );
  });
  test('a repository the account cannot see is gone, one with no room is no-room', async () => {
    const w = world({ free: 5 });
    const answer = await w.placement([1, 99]);
    expect(answer.rows[0]).toMatchObject({ id: 1, why: 'no-room' });
    expect(answer.rows[1]).toMatchObject({ id: 99, why: 'gone' });
  });
  test('the key sentence and the later account: linked is said, the first account decides laterUses', async () => {
    const w = world({ accounts: [BEN] });
    const answer = await w.placement([1]);
    expect(answer.key).toEqual({ present: false, linked: false });
    expect(answer.laterUses).toBe('ben');
  });
  test('the setup (folder) is refused in words until round 3', async () => {
    const w = world();
    await expect(w.service.placement(ANNA, { folder: '/home/anna', ids: [1] }, w.outside)).rejects.toMatchObject({
      status: 422,
    });
  });
});

describe('a press', () => {
  test('links the account (appended), makes the key, copies one at a time, and the rows are adopted', async () => {
    const w = world({ accounts: [BEN] });
    const first = await w.press([1, 2]);
    expect(first.jobs.map(job => job.state)).toEqual(['next', 'next']);
    const done = await w.settled();
    expect(w.linked).toEqual([[BEN, ANNA]]);
    expect(done.jobs.map(job => job.state)).toEqual(['here', 'here']);
    expect(w.ran.map(run => run.name)).toEqual(['timetable', 'garden']);
    // the picked account is not the project's first: its rows are pinned to it
    expect(w.adopted.every(row => row.account === ANNA)).toBe(true);
    expect(w.ran.every(run => run.address.startsWith('git@github.com:octo-fake/'))).toBe(true);
  });
  test('a project with no account takes the picked one as its first, and no row is pinned', async () => {
    const w = world();
    await w.press([1]);
    await w.settled();
    expect(w.linked).toEqual([[ANNA]]);
    expect(w.adopted).toEqual([{ path: 'timetable' }]);
  });
  test('no key: nothing is copied, the account is named, and the link stays and is said', async () => {
    const w = world({ keyFails: true });
    await expect(w.press([1])).rejects.toMatchObject({ status: 503, message: expect.stringContaining('@anna') });
    expect(w.ran).toEqual([]);
    expect(w.linked).toEqual([[ANNA]]);
  });
  test('a changed placement is a 409 with the new answer; nothing is linked or copied', async () => {
    const w = world();
    const shown = await w.placement([1]);
    const moved = world({ names: ['timetable'] });
    const error = await moved.service
      .copy(ANNA, { project: PROJECT, ids: [1], placement: shown }, moved.outside)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(409);
    expect((error as ApiError).code).toBe(GIT_COPY_CODES.placementChanged);
    expect(JSON.stringify((error as ApiError).extra)).toContain('octo-fake-timetable');
    expect(moved.linked).toEqual([]);
  });
  test('a foreign folder turning up and the free room moving are NO change for a row', async () => {
    const w = world();
    const shown = await w.placement([1]);
    const later = world({ names: ['something-else'], free: 5_000_000 });
    const answer = await later.service.copy(ANNA, { project: PROJECT, ids: [1], placement: shown }, later.outside);
    expect(answer.jobs).toHaveLength(1);
  });
  test('a refused key stops ALL the rest and says which account; one failed copy does not stop the others', async () => {
    const refused = world({
      repos: [repo(1, 'a'), repo(2, 'b'), repo(3, 'c')],
      ends: {
        b: {
          kind: 'failed',
          keyRefused: true,
          words: 'GitHub did not accept the key for @anna, so nothing was copied.',
        },
      },
    });
    await refused.press([1, 2, 3]);
    const stopped = await refused.settled();
    expect(stopped.jobs.map(job => job.state)).toEqual(['here', 'not-copied', 'not-copied']);
    expect(stopped.jobs[2]?.words).toBe(GIT_COPY_WORDS.restStopped('anna'));
    expect(refused.ran).toHaveLength(2);
    const failed = world({
      repos: [repo(1, 'a'), repo(2, 'b'), repo(3, 'c')],
      ends: { b: { kind: 'failed', words: 'The copy did not finish. Check the connection and try again.' } },
    });
    await failed.press([1, 2, 3]);
    expect((await failed.settled()).jobs.map(job => job.state)).toEqual(['here', 'not-copied', 'here']);
  });
  test('GitHub now calls the repository something else: it is not copied, and the new name is said', async () => {
    const w = world({ githubNow: { 1: { owner: 'octo-fake', name: 'timetable-2' } } });
    await w.press([1]);
    const done = await w.settled();
    expect(done.jobs[0]?.state).toBe('not-copied');
    expect(done.jobs[0]?.words).toContain('octo-fake/timetable-2');
    expect(w.ran).toEqual([]);
    const gone = world({ githubNow: { 1: 404 } });
    await gone.press([1]);
    expect((await gone.settled()).jobs[0]?.words).toContain('cannot see');
  });
  test('the queue has a top of 100 per project, said in words', async () => {
    const repos = Array.from({ length: GIT_COPY_MAX_QUEUED }, (_, k) => repo(k + 1, `r${String(k + 1)}`));
    const w = world({ repos: [...repos, repo(500, 'extra')], ends: {} });
    let release: () => void = () => undefined;
    const hold = new Promise<void>(done => {
      release = done;
    });
    const slow = world({
      repos: [...repos, repo(500, 'extra')],
      ends: Object.fromEntries(
        repos.map(each => [
          each.name,
          async (): Promise<CopyEnd> => (await hold, { kind: 'here', path: '/x', words: 'here' }),
        ]),
      ),
    });
    await slow.press(repos.map(each => each.id));
    await expect(slow.press([500])).rejects.toMatchObject({ status: 429 });
    release();
    await slow.settled();
    expect(w.ran).toEqual([]);
  });
  test('Cancel of a waiting copy ends it at once; of a running one ends git first and waits for it', async () => {
    let started: () => void = () => undefined;
    const running = new Promise<void>(done => {
      started = done;
    });
    const w = world({
      repos: [repo(1, 'a'), repo(2, 'b')],
      ends: {
        a: async () => {
          started();
          await new Promise(done => setTimeout(done, 30));
          return { kind: 'cancelled', words: GIT_COPY_WORDS.cancelled };
        },
      },
    });
    const answer = await w.press([1, 2]);
    const [first, second] = answer.jobs;
    await running;
    const waiting = await w.service.cancel(ANNA, second?.id ?? '');
    expect(waiting).toMatchObject({ state: 'cancelled', words: GIT_COPY_WORDS.cancelled });
    const live = await w.service.cancel(ANNA, first?.id ?? '');
    expect(w.ran[0]?.signal.aborted).toBe(true);
    expect(live.state).toBe('cancelled');
    expect(w.ran).toHaveLength(1);
  });
  test("a cancel of another account's job is a 404", async () => {
    const w = world();
    const answer = await w.press([1]);
    await expect(w.service.cancel(BEN, answer.jobs[0]?.id ?? '')).rejects.toMatchObject({ status: 404 });
    await w.settled();
  });
  test('after a restart the first read names part folders and deletes nothing; a second read does not repeat it', async () => {
    const part = '.fy-copy-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const w = world({ names: [part, 'keep'] });
    const first = await w.service.read(ANNA, PROJECT, w.outside);
    expect(first.words).toContain(GIT_COPY_WORDS.halfCopied(`/home/anna/work/${part}`));
    expect((await w.service.read(ANNA, PROJECT, w.outside)).words).toBe('Nothing is being copied.');
  });
  test('the answer is for the project, whichever account asked', async () => {
    const w = world();
    await w.press([1]);
    await w.settled();
    expect((await w.service.read(BEN, PROJECT, w.outside)).jobs).toHaveLength(1);
  });
});
