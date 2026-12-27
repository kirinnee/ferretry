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
  /** Folders (by name) that read as empty when opened. */
  empty?: string[];
  /** Folders (by last name) the gate refuses to open. */
  refused?: string[];
  repos?: GitRepository[];
  accounts?: string[];
  platform?: NodeJS.Platform;
  ends?: Record<string, CopyEnd | (() => Promise<CopyEnd>)>;
  keyFails?: boolean;
  /** ssh is not on the computer. */
  noSsh?: boolean;
  free?: number;
  githubNow?: Record<number, { owner: string; name: string } | 404>;
  /** GitHub ANSWERS a status (as the real api does) instead of a repository. */
  githubStatus?: Record<number, { status: number; headers?: Record<string, string> }>;
  /** Registered projects' repository rows (the home project lists everything below the home). */
  rows?: { path: string; remote: string }[];
  /** Another registered project (the home project, say) holding repository rows. */
  others?: { id: string; name: string; path: string; repos: { path: string; remote: string }[] }[];
  folder?: string;
  /** Runs inside the account's repository read: after the press first looked at the project, before it links the account. */
  onRead?: { run?: () => void };
  /** The service's clock (milliseconds); a test moves it. */
  clock?: { at: number };
}

function world(options: Options = {}) {
  const names = options.names ?? [];
  const folder = options.folder ?? '/home/anna/work';
  const accounts = new Map([
    [ANNA, account(ANNA, 'anna')],
    [BEN, account(BEN, 'ben')],
  ]);
  const list = options.repos ?? [repo(1, 'timetable'), repo(2, 'garden')];
  const project = {
    id: PROJECT,
    name: 'work',
    path: folder,
    accounts: options.accounts,
    repos: options.rows ?? [],
    extraRepos: [],
  };
  const linked: string[][] = [];
  const adopted: { path: string; account?: string }[] = [];
  const keyCalls: string[] = [];
  const ran: CopyRun[] = [];
  const gate: FolderGate = {
    verdict: async () => undefined,
    open: async path =>
      (options.refused ?? []).includes(path.split('/').pop() ?? '')
        ? { ok: false as const, reason: 'refused' as const }
        : {
            ok: true as const,
            folder: {
              real: path,
              entries: async () => ({
                entries: (options.empty ?? []).includes(path.split('/').pop() ?? '')
                  ? []
                  : names.map(name => ({ name, kind: 'directory' as const })),
                more: false,
              }),
              lookup: async name => (names.includes(name) ? 'present' : 'missing'),
              device: async () => '1',
              close: async () => undefined,
            },
          },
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
        const answered = options.githubStatus?.[id];
        if (answered !== undefined)
          return { status: answered.status, body: undefined, headers: answered.headers ?? {} };
        const now = options.githubNow?.[id];
        if (now === 404) throw new ApiError(404, 'not found', 'x');
        const found = now ?? list.find(each => each.id === id);
        return { status: 200, body: { name: found?.name, owner: { login: found?.owner } }, headers: {} };
      },
    },
    repositories: {
      read: async id => {
        options.onRead?.run?.();
        return {
          account: id,
          login: 'anna',
          repositories: list,
          complete: true,
          limit: 1000,
          search: false,
          readAt: '2026-12-27T08:00:00.000Z',
          organisations: [],
        };
      },
    },
    projects: {
      find: async id => (id === PROJECT ? (project as never) : undefined),
      list: async () => [project as never, ...((options.others ?? []) as never[])],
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
    sshPresent: async () => options.noSsh !== true,
    loginOf: async id => accounts.get(id as GitAccountId)?.login,
    freeKb: async () => options.free,
    platform: options.platform ?? 'linux',
    disk,
    newId: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`,
    now: () => options.clock?.at ?? 1_000_000,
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
  test('a repository called like a hidden folder or node_modules never gets that name: owner-name, said', async () => {
    const w = world({ repos: [repo(1, '.github'), repo(2, 'node_modules'), repo(3, '.ssh', 'anna')] });
    const rows = (await w.placement([1, 2, 3])).rows;
    expect(rows.map(row => row.folderName)).toEqual(['octo-fake-.github', 'octo-fake-node_modules', 'anna-.ssh']);
    expect(rows.every(row => row.renamed === true)).toBe(true);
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
    expect(first.jobs.some(job => job.state === 'next' || job.state === 'copying')).toBe(true);
    const done = await w.settled();
    expect(w.linked).toEqual([[BEN, ANNA]]);
    expect(done.jobs.map(job => job.state)).toEqual(['here', 'here']);
    // a page loaded again in the middle of a copy can name its rows: owner and name are on every job
    expect(done.jobs.map(job => job.name)).toEqual(['timetable', 'garden']);
    expect(done.jobs.every(job => job.owner === 'octo-fake')).toBe(true);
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
  test('a project whose folder is itself a repository: every row says so, and the press links nothing, makes no key, copies nothing', async () => {
    const w = world({ names: ['.git', 'src'] });
    const shown = await w.placement([1, 2]);
    expect(shown.rows.map(row => row.why)).toEqual(['project-is-repository', 'project-is-repository']);
    expect(shown.rows[0]?.words).toBe('This project is itself a repository, so nothing is copied into it.');
    expect(shown.rows.every(row => row.path === undefined)).toBe(true);
    const answer = await w.press([1, 2]);
    // each row ends as "not copied" with the sentence; nothing is linked, no key is made, nothing runs
    expect(answer.jobs.map(job => job.state)).toEqual(['not-copied', 'not-copied']);
    expect(
      answer.jobs.every(job => job.words === 'This project is itself a repository, so nothing is copied into it.'),
    ).toBe(true);
    expect(w.linked).toEqual([]);
    expect(w.keyCalls).toEqual([]);
    expect(w.ran).toEqual([]);
  });
  test('no ssh on the computer: said as it is, with the way to fix it, the link stays and is said, nothing else is blamed', async () => {
    const w = world({ keyFails: true, noSsh: true });
    const said = (await w.press([1]).catch((e: unknown) => e)) as ApiError;
    expect(said.status).toBe(503);
    expect(said.message).toContain(GIT_COPY_WORDS.sshMissing);
    expect(said.message).toContain(GIT_COPY_WORDS.stillLinked('anna'));
    expect(w.ran).toEqual([]);
    expect(w.linked).toEqual([[ANNA]]);
    // a key that fails with ssh present keeps today's sentence
    const other = world({ keyFails: true });
    await expect(other.press([1])).rejects.toMatchObject({
      message: expect.stringContaining('could not make or use a key'),
    });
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
  test('fail, press again, read: the NEW job of the repository is first, running and waiting before the ended ones', async () => {
    const clock = { at: 1_000_000 };
    const w = world({
      repos: [repo(1, 'a'), repo(2, 'b')],
      clock,
      ends: { a: { kind: 'failed', words: 'The copy did not finish. Check the connection and try again.' } },
    });
    await w.press([1]);
    const failed = await w.settled();
    expect(failed.jobs.map(job => job.state)).toEqual(['not-copied']);
    const oldId = failed.jobs[0]?.id;
    // Time moves between the two presses: the newer job ended later than the older one (a read now looks at the folder first, so the new job may already be over).
    clock.at += 1000;
    await w.press([1, 2]);
    const again = await w.service.read(ANNA, PROJECT, w.outside);
    // The contract's order: the running and waiting ones first, then the ended, the newest first: of one repository the FIRST job counts.
    const ofOne = again.jobs.filter(job => job.repositoryId === 1);
    expect(ofOne).toHaveLength(2);
    expect(ofOne[0]?.id).not.toBe(oldId);
    expect(ofOne[1]?.id).toBe(oldId);
    expect(ofOne[1]?.state).toBe('not-copied');
    const states = again.jobs.map(job => job.state);
    const firstEnded = states.findIndex(state => state !== 'next' && state !== 'copying');
    expect(firstEnded === -1 || states.slice(firstEnded).every(state => state !== 'next' && state !== 'copying')).toBe(
      true,
    );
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
  test('any account the caller may use cancels any job of the project; an unknown job is a 404', async () => {
    const w = world();
    const answer = await w.press([1]);
    const job = await w.service.cancel(BEN, answer.jobs[0]?.id ?? '');
    expect(['cancelled', 'here']).toContain(job.state);
    await expect(w.service.cancel(BEN, '99999999-9999-4999-8999-999999999999')).rejects.toMatchObject({ status: 404 });
    await w.settled();
  });
  test("GitHub's answered status is heard: 404 is gone, 401 stops the rest, a used-up limit says so with the time and blames nobody", async () => {
    const gone = world({ githubStatus: { 1: { status: 404 } } });
    await gone.press([1]);
    expect((await gone.settled()).jobs[0]?.words).toContain('cannot see');
    const refused = world({ repos: [repo(1, 'a'), repo(2, 'b')], githubStatus: { 1: { status: 401 } } });
    await refused.press([1, 2]);
    const stopped = await refused.settled();
    expect(stopped.jobs.map(job => job.state)).toEqual(['not-copied', 'not-copied']);
    expect(stopped.jobs[1]?.words).toBe(GIT_COPY_WORDS.restStopped('anna'));
    expect(refused.ran).toEqual([]);
    for (const status of [
      { status: 429 },
      { status: 403, headers: { rateLimitRemaining: '0', rateLimitReset: '1798000000' } },
    ]) {
      const limited = world({ githubStatus: { 1: status } });
      await limited.press([1]);
      const words = (await limited.settled()).jobs[0]?.words ?? '';
      expect(words).toContain('limit');
      expect(words).not.toContain('can no longer be used');
    }
  });
  test('no row to copy = no link and no key', async () => {
    const w = world({
      repos: [repo(1, 'timetable')],
      rows: [{ path: 'timetable', remote: 'https://github.com/octo-fake/timetable' }],
    });
    const answer = await w.press([1]);
    expect(answer.jobs[0]).toMatchObject({ state: 'not-copied' });
    expect(w.linked).toEqual([]);
    expect(w.keyCalls).toEqual([]);
  });
  test('a repository that is on this computer says where it lies and is not copied', async () => {
    const w = world({
      folder: '/home/anna/other',
      others: [
        {
          id: 'p2',
          name: 'home',
          path: '/home/anna',
          repos: [{ path: 'dev/timetable', remote: 'https://github.com/octo-fake/timetable' }],
        },
      ],
    });
    const row = (await w.placement([1])).rows[0];
    expect(row).toMatchObject({ why: 'on-computer', path: '/home/anna/dev/timetable' });
    expect(row?.words).toContain('/home/anna/dev/timetable');
  });
  test('the same id waiting or being copied is not offered a second time', async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>(done => {
      release = done;
    });
    const w = world({ ends: { timetable: async () => (await hold, { kind: 'here', path: '/x', words: 'here' }) } });
    await w.press([1]);
    expect((await w.placement([1])).rows[0]).toMatchObject({ why: 'in-project', words: 'It is being copied.' });
    release();
    await w.settled();
  });
  test('two accounts one after the other: the second press gets its name through the 409, nothing is copied under a name not shown', async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>(done => {
      release = done;
    });
    const w = world({
      repos: [repo(1, 'app', 'anna'), repo(2, 'app', 'ben')],
      ends: { app: async () => (await hold, { kind: 'here', path: '/x', words: 'here' }) },
    });
    // the page asks for the second account BEFORE the first press runs: both say "app"
    const shown = await w.service.placement(BEN, { project: PROJECT, ids: [2], alsoTicked: 1 }, w.outside);
    expect(shown.rows[0]?.folderName).toBe('app');
    await w.press([1], { alsoTicked: 1 });
    const error = await w.service
      .copy(BEN, { project: PROJECT, ids: [2], alsoTicked: 1, placement: shown }, w.outside)
      .catch((e: unknown) => e);
    expect((error as ApiError).status).toBe(409);
    expect(JSON.stringify((error as ApiError).extra)).toContain('ben-app');
    release();
    await w.settled();
    expect(w.ran.map(run => run.name)).toEqual(['app']);
  });
  test('capitals do not matter between the folder and the repository: Home-Manager goes straight into home-manager', async () => {
    const w = world({ folder: '/home/anna/home-manager', repos: [repo(1, 'Home-Manager')] });
    expect((await w.placement([1])).mode).toBe('straight-in');
  });
  test('a used-up limit: no clock or zone in any words, the instant is a field, and the rest say the true reason', async () => {
    const w = world({
      repos: [repo(1, 'a'), repo(2, 'b')],
      githubStatus: { 1: { status: 403, headers: { rateLimitRemaining: '0', rateLimitReset: '1798000000' } } },
    });
    await w.press([1, 2]);
    const done = await w.settled();
    for (const job of done.jobs) {
      expect(job.words).not.toMatch(/pacific|PST|PDT|UTC|\d:\d\d/iu);
      expect(job.words).not.toContain('can no longer be used');
      expect(job.until).toBe('2026-12-23T04:26:40.000Z');
    }
    expect(done.jobs[1]?.words).toBe(GIT_COPY_WORDS.restLimit('anna'));
  });
  test('after a restart an empty part beside a .git is "cut short"; a part without a .git is "half copied"', async () => {
    const part = '.fy-copy-in-cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const withGit = world({ names: [part, '.git'], empty: [part] });
    const first = await withGit.service.read(ANNA, PROJECT, withGit.outside);
    expect(first.words).toContain('copy was cut short');
    expect(first.words).not.toContain('Half copied');
    const without = world({ names: [part] });
    expect((await without.service.read(ANNA, PROJECT, without.outside)).words).toContain('Half copied in');
  });
  test('a project that is ALREADY a repository: an empty OWN-folder part beside its .git is half copied, never "cut short" (only a straight copy leaves that mark)', async () => {
    const part = '.fy-copy-ffffffff-ffff-4fff-8fff-ffffffffffff';
    const w = world({ names: [part, '.git'], empty: [part] });
    const words = (await w.service.read(ANNA, PROJECT, w.outside)).words;
    expect(words).toContain('Half copied in');
    expect(words).not.toContain('copy was cut short');
  });
  test('a 429, a 403 with none left stop the rest with the limit as the reason; a 403 with some left stops only that repository', async () => {
    for (const status of [{ status: 429 }, { status: 403, headers: { rateLimitRemaining: '0' } }]) {
      const w = world({ repos: [repo(1, 'a'), repo(2, 'b')], githubStatus: { 1: status } });
      await w.press([1, 2]);
      const done = await w.settled();
      expect(done.jobs[1]?.words).toBe(GIT_COPY_WORDS.restLimit('anna'));
      expect(w.ran).toEqual([]);
    }
    const some = world({
      repos: [repo(1, 'a'), repo(2, 'b')],
      githubStatus: { 1: { status: 403, headers: { rateLimitRemaining: '12' } } },
    });
    await some.press([1, 2]);
    const done = await some.settled();
    expect(done.jobs[0]?.words).toContain('organisation');
    expect(done.jobs[1]?.state).toBe('here');
    expect(some.ran.map(run => run.name)).toEqual(['b']);
  });
  test('the account stays linked after nothing was copied, and the words say so with the way to take it off', async () => {
    const w = world({ githubStatus: { 1: { status: 404 } } });
    await w.press([1]);
    const done = await w.settled();
    expect(w.linked.length).toBe(1);
    expect(done.words).toContain(GIT_COPY_WORDS.stillLinked('anna'));
  });
  test('an empty part beside a .git: with an index the words say checkout-index alone, without it read-tree first', async () => {
    const part = '.fy-copy-in-dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const withIndex = world({ names: [part, '.git', 'index'], empty: [part] });
    const a = (await withIndex.service.read(ANNA, PROJECT, withIndex.outside)).words;
    expect(a).toContain('git checkout-index -a writes');
    expect(a).not.toContain('read-tree');
    const without = world({ names: [part, '.git'], empty: [part] });
    expect((await without.service.read(ANNA, PROJECT, without.outside)).words).toContain(
      'git read-tree HEAD and then git checkout-index -a',
    );
  });
  test('a .git that cannot be looked into: the cut-short words name no command', async () => {
    const part = '.fy-copy-in-eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const w = world({ names: [part, '.git'], empty: [part], refused: ['.git'] });
    const words = (await w.service.read(ANNA, PROJECT, w.outside)).words;
    expect(words).toContain('copy was cut short');
    expect(words).not.toMatch(/git (read-tree|checkout-index)/u);
  });
  test('a 403 with retry-after and calls left is the second kind of limit: the rest say the limit, until is a field', async () => {
    const w = world({
      repos: [repo(1, 'a'), repo(2, 'b')],
      githubStatus: { 1: { status: 403, headers: { rateLimitRemaining: '40', retryAfter: '120' } } },
    });
    await w.press([1, 2]);
    const done = await w.settled();
    expect(done.jobs[0]?.until).toBeDefined();
    expect(done.jobs[0]?.words).not.toContain('organisation');
    expect(done.jobs[1]?.words).toBe(GIT_COPY_WORDS.restLimit('anna'));
  });
  test('an account taken off the project while the press waited does not come back: the list is read again before it is written', async () => {
    const hook: { run?: () => void } = {};
    const w = world({ accounts: [BEN], onRead: hook });
    const shown = await w.placement([1]);
    hook.run = () => {
      w.project.accounts = [];
    };
    await w.service.copy(ANNA, { project: PROJECT, ids: [1], placement: shown }, w.outside);
    await w.settled();
    expect(w.linked).toEqual([[ANNA]]);
  });
  test('a copy that stopped and left a part folder: the half-copied words stay after the job is forgotten (10 minutes), until a Try again', async () => {
    const names: string[] = [];
    const clock = { at: 1_000_000 };
    const w = world({
      names,
      clock,
      ends: { timetable: { kind: 'failed', words: 'The copy did not finish. Check the connection and try again.' } },
    });
    await w.press([1]);
    const first = await w.settled();
    const left = `.fy-copy-${first.jobs[0]?.id}`;
    names.push(left);
    // while the job is remembered, its own words carry it
    expect((await w.service.read(ANNA, PROJECT, w.outside)).words).not.toContain('Half copied');
    clock.at += 11 * 60 * 1000;
    const later = await w.service.read(ANNA, PROJECT, w.outside);
    expect(later.jobs).toEqual([]);
    expect(later.words).toContain(GIT_COPY_WORDS.halfCopied(`${w.project.path}/${left}`));
    // and it is still said an hour on
    clock.at += 60 * 60 * 1000;
    expect((await w.service.read(ANNA, PROJECT, w.outside)).words).toContain('Half copied');
    // a press of ANOTHER repository drops the note, and the folder A left is still said
    await w.press([2]);
    expect((await w.settled()).words).toContain(GIT_COPY_WORDS.halfCopied(`${w.project.path}/${left}`));
  });
  test('"still linked" is not said once the project no longer lists the account', async () => {
    const w = world({ githubStatus: { 1: { status: 404 } } });
    await w.press([1]);
    expect((await w.settled()).words).toContain(GIT_COPY_WORDS.stillLinked('anna'));
    w.project.accounts = [];
    expect((await w.service.read(ANNA, PROJECT, w.outside)).words).not.toContain('still linked');
  });
  test('two presses at the same moment: the same repository is copied once', async () => {
    const w = world();
    await Promise.all([w.press([1]), w.press([1])]);
    await w.settled();
    expect(w.ran.length).toBe(1);
  });
  test('words leave short: an answer at most 1,000 characters, a job at most 4,096', async () => {
    const w = world({ ends: { timetable: { kind: 'failed', words: 'x'.repeat(9000) } } });
    await w.press([1]);
    const done = await w.settled();
    expect(done.words.length).toBeLessThanOrEqual(1000);
    expect(done.jobs[0]?.words.length).toBeLessThanOrEqual(4096);
  });
  test('the half-copied words are kept for every reader until a Try again', async () => {
    const part = '.fy-copy-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const w = world({ names: [part] });
    const first = await w.service.read(ANNA, PROJECT, w.outside);
    const second = await w.service.read(BEN, PROJECT, w.outside);
    expect(first.words).toContain(part);
    expect(second.words).toContain(part);
  });
  test('after a restart the first read names part folders and deletes nothing; later reads keep saying it', async () => {
    const part = '.fy-copy-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const w = world({ names: [part, 'keep'] });
    const first = await w.service.read(ANNA, PROJECT, w.outside);
    expect(first.words).toContain(GIT_COPY_WORDS.halfCopied(`/home/anna/work/${part}`));
    expect((await w.service.read(ANNA, PROJECT, w.outside)).words).toContain('Try again starts new');
  });
  test('the answer is for the project, whichever account asked', async () => {
    const w = world();
    await w.press([1]);
    await w.settled();
    expect((await w.service.read(BEN, PROJECT, w.outside)).jobs).toHaveLength(1);
  });
});
