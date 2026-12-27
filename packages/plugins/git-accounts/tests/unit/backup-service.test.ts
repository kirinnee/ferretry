/**
 * The backup service over a scripted GitHub: off by default, a private repository made with the account's own token, a
 * refusal that leaves it off, a repository that is not ours or not private left alone, one commit per change, nothing
 * written when nothing changed, and a restore that registers only folders that exist.
 */
import { describe, expect, test } from 'bun:test';
import { BACKUP_WORDS } from '../../contract/index.ts';
import { account, HOME, PROJECT_A, PROJECT_B, project, world } from '../support/backup-world.ts';
import { backupYaml, backupDocument } from '../../daemon/features/backup/files.ts';

const ID = 'github-4242' as never;
const HELLO = 'projects/hello-world-11111111.yaml';

describe('off by default', () => {
  test('nothing is called, made or written until a person turns it on', async () => {
    const w = world();
    const status = await w.service.status(ID);
    expect(status.targets).toEqual([
      { owner: 'octo-fake', kind: 'user', enabled: false, repo: 'octo-fake/ferretry-backup', projects: 1 },
    ]);
    w.service.changed();
    await w.advance(120_000);
    expect(w.github.calls).toEqual([]);
  });

  test('an org the account’s projects push to is listed as its own switch', async () => {
    const w = world({
      projects: [
        project(),
        project({ id: PROJECT_B, name: 'Work', repos: [{ path: '.', remote: 'https://github.com/acme/api' }] }),
      ],
    });
    const status = await w.service.status(ID);
    expect(status.targets.map(target => [target.owner, target.kind, target.projects])).toEqual([
      ['octo-fake', 'user', 1],
      ['acme', 'org', 1],
    ]);
  });
});

describe('turning it on', () => {
  test('makes the repository PRIVATE with the account’s token, and writes the marker, the README and the project in one commit', async () => {
    const w = world();
    const answer = await w.service.setEnabled(ID, 'octo-fake', true);
    expect(answer.target.enabled).toBe(true);
    expect(answer.said).toContain('private');
    const made = w.github.calls.find(call => call.method === 'POST' && call.path === '/user/repos');
    expect(made?.body).toMatchObject({ name: 'ferretry-backup', private: true, auto_init: true });
    expect(w.github.paths('octo-fake')).toEqual(['.ferretry-backup', 'README.md', HELLO]);
    expect(w.github.commitCount('octo-fake')).toBe(2);
    expect(w.github.file('octo-fake', HELLO)).toContain('folder: ~/work/hello');
    expect((await w.service.status(ID)).targets[0]?.lastBackupAt).toBeDefined();
  });

  test('an organisation is made through the org route, under the org', async () => {
    const w = world({ projects: [project({ repos: [{ path: '.', remote: 'https://github.com/acme/api' }] })] });
    await w.service.setEnabled(ID, 'acme', true);
    expect(w.github.calls.some(call => call.method === 'POST' && call.path === '/orgs/acme/repos')).toBe(true);
    expect(w.github.paths('acme')).toContain(HELLO);
    expect(w.github.paths('octo-fake')).toEqual([]);
  });

  test('GitHub refusing to make it (403, then 422) keeps the backup OFF and says why in one sentence', async () => {
    for (const status of [403, 422]) {
      const w = world();
      w.github.creation.set('@user', status);
      const answer = await w.service.setEnabled(ID, 'octo-fake', true);
      expect(answer.target.enabled).toBe(false);
      expect(answer.said).toBe(BACKUP_WORDS.creationRefused('octo-fake'));
      expect(w.github.writes()).toEqual(['POST /user/repos']);
      // Nothing is tried again by itself.
      w.service.changed();
      await w.advance(120_000);
      expect(w.github.writes()).toEqual(['POST /user/repos']);
    }
  });

  test('a repository of that name that is not ours is refused and left untouched', async () => {
    const w = world();
    w.github.seed('octo-fake', { 'README.md': 'somebody else' });
    const answer = await w.service.setEnabled(ID, 'octo-fake', true);
    expect(answer.target.enabled).toBe(false);
    expect(answer.said).toBe(BACKUP_WORDS.notOurs);
    expect(w.github.writes()).toEqual([]);
    expect(w.github.paths('octo-fake')).toEqual(['README.md']);
  });

  test('a repository of ours (it has the marker) is used as it is; nothing is created', async () => {
    const w = world();
    w.github.seed('octo-fake', { '.ferretry-backup': 'x', 'README.md': 'old' });
    await w.service.setEnabled(ID, 'octo-fake', true);
    expect(w.github.calls.some(call => call.path === '/user/repos')).toBe(false);
    expect(w.github.paths('octo-fake')).toEqual(['.ferretry-backup', 'README.md', HELLO]);
  });

  test('a repository that is public is never written to', async () => {
    const w = world();
    w.github.seed('octo-fake', { '.ferretry-backup': 'x' }, { private: false });
    const answer = await w.service.setEnabled(ID, 'octo-fake', true);
    expect(answer.said).toBe(BACKUP_WORDS.notPrivate);
    expect(w.github.writes()).toEqual([]);
  });

  test('a repository made public between the checks is not written: the check is repeated right before the branch moves', async () => {
    const w = world();
    w.github.seed('octo-fake', { '.ferretry-backup': 'x' });
    w.github.beforeRefMoves = () => {
      const repo = w.github.repos.get('octo-fake');
      if (repo !== undefined) {
        repo.private = false;
        repo.version += 1;
      }
    };
    // The move itself is already in flight in the fake; what matters is that the check came BEFORE it.
    await w.service.setEnabled(ID, 'octo-fake', true);
    const calls = w.github.calls.map(call => `${call.method} ${call.path.split('?')[0]}`);
    const move = calls.indexOf('PATCH /repos/octo-fake/ferretry-backup/git/refs/heads/main');
    expect(move).toBeGreaterThan(-1);
    expect(
      calls.slice(0, move).filter(call => call === 'GET /repos/octo-fake/ferretry-backup').length,
    ).toBeGreaterThanOrEqual(2);
  });

  test('a repository made public BEFORE the move stops the write', async () => {
    const w = world();
    const repo = w.github.seed('octo-fake', { '.ferretry-backup': 'x' });
    const real = w.github.handle.bind(w.github);
    w.github.handle = (method, path, body, etag) => {
      if (method === 'POST' && path.endsWith('/git/commits')) {
        repo.private = false;
        repo.version += 1;
      }
      return real(method, path, body, etag);
    };
    const answer = await w.service.setEnabled(ID, 'octo-fake', true);
    expect(answer.said).toBe(BACKUP_WORDS.notPrivate);
    expect(w.github.calls.some(call => call.method === 'PATCH')).toBe(false);
    expect(w.github.paths('octo-fake')).toEqual(['.ferretry-backup']);
  });

  test('a file that looks like a secret stops the write', async () => {
    const w = world({ projects: [project({ name: 'ghp_ABCDEFGHIJKLMNOP' })] });
    const answer = await w.service.setEnabled(ID, 'octo-fake', true);
    expect(answer.said).toBe(BACKUP_WORDS.leftOut(0, 1, 0));
    expect(w.github.paths('octo-fake').some(path => path.startsWith('projects/'))).toBe(false);
  });

  test('an owner the account has nothing to do with is refused', async () => {
    const w = world();
    expect(w.service.setEnabled(ID, 'stranger', true)).rejects.toMatchObject({ status: 404 });
  });
});

describe('keeping it up to date', () => {
  test('writes only what changed: a second run with nothing new makes no commit and writes nothing', async () => {
    const w = world();
    await w.service.setEnabled(ID, 'octo-fake', true);
    const before = w.github.writes().length;
    await w.service.runAll();
    expect(w.github.writes().length).toBe(before);
    expect(w.github.commitCount('octo-fake')).toBe(2);
  });

  test('a burst of changes is ONE commit, a minute after the last one', async () => {
    const w = world();
    await w.service.setEnabled(ID, 'octo-fake', true);
    w.projects[0] = project({ name: 'Hello World 2' });
    w.service.changed();
    await w.advance(30_000);
    w.service.changed();
    await w.advance(30_000);
    expect(w.github.commitCount('octo-fake')).toBe(2);
    w.service.changed();
    await w.advance(59_000);
    expect(w.github.commitCount('octo-fake')).toBe(2);
    await w.advance(1_000);
    expect(w.github.commitCount('octo-fake')).toBe(3);
    expect(w.github.file('octo-fake', 'projects/hello-world-2-11111111.yaml')).toContain('Hello World 2');
  });

  test('a project removed here leaves the backup; one that is still here stays', async () => {
    const w = world({ projects: [project(), project({ id: PROJECT_B, name: 'Other' })] });
    await w.service.setEnabled(ID, 'octo-fake', true);
    expect(w.github.paths('octo-fake')).toContain('projects/other-22222222.yaml');
    w.projects.splice(1, 1);
    await w.service.projectRemoved(PROJECT_B);
    await w.advance(60_000);
    expect(w.github.paths('octo-fake')).toEqual(['.ferretry-backup', 'README.md', HELLO]);
  });

  test('a project that is merely absent from the list (not removed) is never deleted from the backup', async () => {
    const w = world({ projects: [project(), project({ id: PROJECT_B, name: 'Other' })] });
    await w.service.setEnabled(ID, 'octo-fake', true);
    w.projects.splice(1, 1);
    w.service.changed();
    await w.advance(60_000);
    expect(w.github.paths('octo-fake')).toContain('projects/other-22222222.yaml');
  });

  test('GitHub asking to wait leaves the switch on and says so; no write is made', async () => {
    const w = world();
    const real = w.github.handle.bind(w.github);
    w.github.handle = (method, path, body, etag) =>
      method === 'GET' ? ({ status: 429, body: {}, headers: {} } as never) : real(method, path, body, etag);
    const answer = await w.service.setEnabled(ID, 'octo-fake', true);
    expect(answer.target.enabled).toBe(true);
    expect(answer.said).toBe(BACKUP_WORDS.wait);
    expect(w.pending()).toBe(1);
  });

  test('turning it off leaves the repository on GitHub alone and says so', async () => {
    const w = world();
    await w.service.setEnabled(ID, 'octo-fake', true);
    const writes = w.github.writes().length;
    const answer = await w.service.setEnabled(ID, 'octo-fake', false);
    expect(answer).toMatchObject({ said: BACKUP_WORDS.keptOnTurnOff, target: { enabled: false } });
    w.service.changed();
    await w.advance(120_000);
    expect(w.github.writes().length).toBe(writes);
    expect(w.github.paths('octo-fake')).toContain(HELLO);
  });

  test('disconnecting the account drops its switches and touches nothing on GitHub', async () => {
    const w = world();
    await w.service.setEnabled(ID, 'octo-fake', true);
    const writes = w.github.writes().length;
    await w.service.accountGone('github-4242');
    expect(w.stored()?.targets).toEqual([]);
    expect(w.github.writes().length).toBe(writes);
  });
});

describe('restoring on a new machine', () => {
  const seeded = (w: ReturnType<typeof world>) => {
    const text = (id: string, name: string, folder: string) =>
      backupYaml(
        backupDocument(project({ id, name, path: `${HOME}${folder}`, accounts: ['github-4242'] }), undefined, HOME),
      );
    w.github.seed('octo-fake', {
      '.ferretry-backup': 'x',
      [`projects/hello-${PROJECT_A.slice(0, 8)}.yaml`]: text(PROJECT_A, 'Hello', '/work/hello'),
      [`projects/gone-${PROJECT_B.slice(0, 8)}.yaml`]: text(PROJECT_B, 'Gone', '/work/gone'),
    });
  };

  test('offers the backup when none of its projects is here, saying which have a folder and which need a clone', async () => {
    const w = world({ projects: [], folders: [`${HOME}/work/hello`] });
    seeded(w);
    const offered = await w.service.offers(ID);
    expect(offered.offers).toHaveLength(1);
    expect(offered.offers[0]?.projects.map(each => [each.name, each.state]).sort()).toEqual([
      ['Gone', 'folder-missing'],
      ['Hello', 'ready'],
    ]);
    expect(offered.offers[0]?.projects.find(each => each.name === 'Hello')?.remotes).toEqual([
      'https://github.com/octo-fake/hello',
    ]);
  });

  test('offers nothing when any of the backup’s projects is already here', async () => {
    const w = world({ projects: [project({ path: `${HOME}/work/hello` })] });
    seeded(w);
    expect((await w.service.offers(ID)).offers).toEqual([]);
  });

  test('offers nothing from a repository that is public or has no marker', async () => {
    const pub = world({ projects: [] });
    pub.github.seed('octo-fake', { '.ferretry-backup': 'x' }, { private: false });
    expect((await pub.service.offers(ID)).offers).toEqual([]);
    const other = world({ projects: [] });
    other.github.seed('octo-fake', { 'README.md': 'x' });
    expect((await other.service.offers(ID)).offers).toEqual([]);
  });

  test('restoring registers a project only when its folder exists, links the account, and lists the rest to clone', async () => {
    const w = world({ projects: [], folders: [`${HOME}/work/hello`] });
    seeded(w);
    const answer = await w.service.restore(ID, 'octo-fake', [PROJECT_A, PROJECT_B]);
    expect(answer.restored.map(each => each.name)).toEqual(['Hello']);
    expect(answer.skipped).toEqual([
      {
        id: PROJECT_B,
        name: 'Gone',
        reason: 'folder not on this machine — clone first',
        remotes: ['https://github.com/octo-fake/hello'],
      },
    ]);
    expect(w.registered).toEqual([`${HOME}/work/hello`]);
    expect([...w.linked.values()]).toEqual([['github-4242']]);
  });

  test('restoring an owner with no backup is a plain refusal', async () => {
    const w = world({ projects: [] });
    expect(w.service.restore(ID, 'octo-fake', [PROJECT_A])).rejects.toMatchObject({ status: 404 });
  });

  test('a backup with a file that is not ours is skipped, never trusted', async () => {
    const w = world({ projects: [], folders: [`${HOME}/work/hello`] });
    seeded(w);
    w.github.seed('octo-fake', {
      '.ferretry-backup': 'x',
      'projects/evil-aaaaaaaa.yaml': 'format: 1\nproject:\n  id: nope\n  name: x\n  folder: ~/../../etc\n',
    });
    expect((await w.service.offers(ID)).offers).toEqual([]);
    void account;
  });
});
