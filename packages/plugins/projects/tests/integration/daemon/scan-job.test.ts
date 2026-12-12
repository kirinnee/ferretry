import { describe, expect, test } from 'bun:test';
import { device, owner, testHost } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import {
  type ProjectInfo,
  type ProjectJob,
  type ProjectReposAnswer,
  ProjectJobSchema,
} from '../../../contract/index.ts';
import { implementProjects } from '../../../daemon/index.ts';
import type { FolderBrowser } from '../../../daemon/features/folders/port.ts';
import { fakeMachine } from '../../unit/daemon/support.ts';

const ROOT = '/home/me/work/alpha';
const AT = '2026-11-19T00:00:00.000Z' as Instant;
/** Under the root: two repositories (`a`, `c`) and a plain folder `b` the scan has to open to look in. */
const TREE: Record<string, readonly string[]> = { [ROOT]: ['a', 'b', 'c'], [`${ROOT}/b`]: [] };
const REPOS = new Set(['a', 'c']);

/** A machine whose folder `b` the scan cannot get into until the test lets it: the scan is held open mid-walk. */
const heldAtB = () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  let reached: () => void = () => undefined;
  const atB = new Promise<void>(resolve => {
    reached = resolve;
  });
  const browser: FolderBrowser = {
    home: async () => '/home/me',
    holdsSignIn: async () => false,
    leaf: async () => 'present',
    realPaths: async paths => [...paths],
    open: async (path, verdict) => {
      if ((await verdict(path)) !== undefined) return { ok: false, reason: 'refused' };
      if (path === `${ROOT}/b`) {
        reached();
        await gate;
      }
      return {
        ok: true,
        folder: {
          real: path,
          entries: async () => ({
            entries: (TREE[path] ?? []).map(name => ({ name, kind: 'directory' as const, modified: AT })),
            more: false,
          }),
          lookup: async () => 'missing',
          readText: async rel => {
            const name = /^(.+)\/\.git\/config$/u.exec(rel)?.[1];
            return name === undefined ? undefined : `[remote "origin"]\n\turl = https://github.com/o/${name}.git\n`;
          },
          hasGit: async name => REPOS.has(name),
          device: async () => 'd1',
          makeLeaf: async () => ({ kind: 'failed' }),
          close: async () => undefined,
        },
      };
    },
  };
  return { browser, atB, release };
};

const start = async () => {
  const held = heldAtB();
  const host = await testHost({
    plugins: [implementProjects(fakeMachine([ROOT]), { browser: held.browser })],
  });
  const project = (
    await host.request('POST', '/v1/projects', { body: { kind: 'existing-folder', path: ROOT }, as: owner() })
  ).json<ProjectInfo>();
  const job = async (id: string) =>
    ProjectJobSchema.parse((await host.request('GET', `/v1/projects/jobs/${id}`, { as: owner() })).json());
  return { host, held, project, job };
};

describe('POST /v1/projects/:id/repos/scan', () => {
  test('answers 202 at once; the counts rise while the walk runs; the job ends with exactly what the plain route answers', async () => {
    const { host, held, project, job } = await start();

    const response = await host.request('POST', `/v1/projects/${project.id}/repos/scan`, { as: owner() });
    expect(response.status).toBe(202);
    const first = ProjectJobSchema.parse(response.json());
    expect(first).toMatchObject({ kind: 'scan', phase: 'scanning' });

    await held.atB;
    const midway = await job(first.id);
    expect(midway).toMatchObject({ phase: 'scanning', foldersChecked: 2, reposFound: 2 });
    expect(midway.repos).toBeUndefined();

    held.release();
    let ended: ProjectJob = midway;
    for (let tries = 0; tries < 50 && ended.phase === 'scanning'; tries++) {
      await new Promise(resolve => setTimeout(resolve, 5));
      ended = await job(first.id);
    }

    expect(ended).toMatchObject({ phase: 'done', foldersChecked: 2, reposFound: 2 });
    const plain = (
      await host.request('GET', `/v1/projects/${project.id}/repos`, { as: owner() })
    ).json<ProjectReposAnswer>();
    expect(ended.repos).toEqual(plain);
    expect(plain.repos.map(repo => repo.path)).toEqual(['a', 'c']);
    const listed = (await host.request('GET', '/v1/projects', { as: owner() })).json<ProjectInfo[]>();
    expect(listed[0]?.repos?.map(repo => repo.path)).toEqual(['a', 'c']);
  });
  test('a project that is not registered is a 404 and starts nothing; a bad id is a 400', async () => {
    const { host } = await start();
    const missing = await host.request('POST', '/v1/projects/00000000-0000-4000-8000-0000000000ff/repos/scan', {
      as: owner(),
    });
    expect(missing.status).toBe(404);
    expect((await host.request('POST', '/v1/projects/nope/repos/scan', { as: owner() })).status).toBe(400);
  });
  test('a paired device holding the filesystem use grant may start it', async () => {
    const { host, held, project } = await start();
    held.release();
    const allowed = await host.request('POST', `/v1/projects/${project.id}/repos/scan`, { as: device('d1') });
    expect(allowed.status).toBe(202);
  });
});
