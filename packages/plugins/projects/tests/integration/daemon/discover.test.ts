import { describe, expect, test } from 'bun:test';
import { type FerretId, FerretStarted, type FerretStartedPayload } from '@ferretry/core-ferrets/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { owner, testHost } from '@ferretry/kernel/testing';
import type { ProjectInfo, SuggestionsAnswer } from '../../../contract/index.ts';
import { implementProjects } from '../../../daemon/index.ts';
import { fakeMachine } from '../../unit/daemon/support.ts';

/** A synthetic machine: `/work/alpha` is a repository, `/work/alpha/src` a folder in it, `/work/alpha-wt` its linked worktree. */
const start = async (registered: readonly string[] = []) => {
  const machine = fakeMachine(['/work/alpha', '/work/alpha/src', '/work/alpha-wt', '/work/plain', '/work/other'], {
    '/work/alpha': '/work/alpha/.git',
    '/work/alpha/src': '/work/alpha/.git',
    '/work/alpha-wt': '/work/alpha/.git',
    '/work/other': '/work/other/.git',
  });
  // Ferrets' stand-in offers `ferret.started` and holds the kernel's hook invoker: a start is the kernel's own observe.
  const held: { observe?: (payload: FerretStartedPayload) => void } = {};
  const ferrets = implementDaemon(
    definePlugin({
      id: 'ferrets',
      title: 'Ferrets',
      version: '5.0.0',
      api: 5,
      core: true,
      kinds: [],
      hooks: { offers: [{ hook: FerretStarted }] },
    }),
    {
      build: ({ hooks }) => {
        held.observe = payload => hooks.observe(FerretStarted, payload);
        return {};
      },
    },
  );
  // A fake machine has no disk: the walk is replaced (it finds nothing), so only ferret-started folders are suggested.
  const host = await testHost({
    plugins: [ferrets, implementProjects(machine, undefined, undefined, async () => ({ suggestions: [] }))],
  });
  const projects = async () => (await host.request('GET', '/v1/projects', { as: owner() })).json<ProjectInfo[]>();
  /** The folders suggested now: only ferret-started ones (no scan has run in this host). */
  const list = async () =>
    (await host.request('GET', '/v1/projects/suggestions', { as: owner() })).json<SuggestionsAnswer>().suggestions;
  for (const path of registered)
    await host.request('POST', '/v1/projects', { body: { kind: 'existing-folder', path }, as: owner() });
  const started = async (folder: string) => {
    held.observe?.({ ferret: 'f1' as FerretId, name: 'worker', role: 'helper', folder, by: 'owner' });
    await host.settle();
  };
  return { list, projects, started };
};

const paths = (rows: readonly { path: string }[]) => rows.map(row => row.path);

describe('a ferret starting in a repository nobody registered suggests it and never registers it (P3)', () => {
  test('the repository is suggested once, marked as one ferrets ran in; no project is made', async () => {
    const { list, projects, started } = await start();
    expect(await list()).toEqual([]);
    await started('/work/alpha');
    await started('/work/alpha');
    const suggested = await list();
    expect(suggested).toHaveLength(1);
    expect(suggested[0]).toMatchObject({ path: '/work/alpha', name: 'alpha', kind: 'repo', ferretsRan: true });
    expect(await projects()).toEqual([]);
  });

  test('a ferret in a subfolder or a linked worktree suggests the repository, not the place it stands', async () => {
    const { list, projects, started } = await start();
    await started('/work/alpha/src');
    await started('/work/alpha-wt');
    expect(paths(await list())).toEqual(['/work/alpha']);
    expect(await projects()).toEqual([]);
  });

  test('a registered repository is not suggested, and its record is exactly as it was', async () => {
    const { list, projects, started } = await start(['/work/alpha']);
    const before = await projects();
    await started('/work/alpha');
    await started('/work/alpha-wt');
    expect(await projects()).toEqual(before);
    expect(await list()).toEqual([]);
  });

  test('a folder that is not a repository suggests nothing; another repository is suggested on its own', async () => {
    const { list, projects, started } = await start(['/work/alpha']);
    await started('/work/plain');
    expect(await list()).toEqual([]);
    await started('/work/other');
    expect(paths(await list())).toEqual(['/work/other']);
    expect(paths(await projects())).toEqual(['/work/alpha']);
  });
});

describe('a ferret starting inside a registered project lands on it (B5-19 S2)', () => {
  test('a repository inside the project is not suggested; the project still holds the folder', async () => {
    const { list, projects, started } = await start(['/work/alpha']);
    const before = await projects();
    await started('/work/alpha/src');
    expect(await projects()).toEqual(before);
    expect(await list()).toEqual([]);
  });
});
