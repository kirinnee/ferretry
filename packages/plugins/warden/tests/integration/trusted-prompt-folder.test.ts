import { expect, test } from 'bun:test';
import type { FerretsApi, ManagedWorktreeSummary } from '@ferretry/core-ferrets/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import { ProjectInfoSchema } from '@ferretry/plugin-projects/contract';
import { trustedPromptFolder } from '../../daemon/adapters/trusted-prompt-folder.ts';

const own = '/work/project';
const managed: ManagedWorktreeSummary = {
  path: own,
  repositoryRoot: '/source',
  commonDirectory: '/source/.git',
  relativeCwd: '',
  branch: 'task',
  createdAt: '2026-12-20T00:00:00.000Z',
  initialHead: 'a'.repeat(40),
  branchPreexisted: false,
};
const project = (over: Record<string, unknown> = {}) =>
  ProjectInfoSchema.parse({
    id: 'a4ef62a1-aef4-47cd-9df9-bdb4ad321cb8',
    name: 'Own project',
    path: own,
    source: 'existing-folder',
    createdAt: '2026-12-20T00:00:00.000Z',
    ...over,
  });
const ferrets = (folder: string | undefined = own, rows: readonly ManagedWorktreeSummary[] | undefined = []) =>
  ({
    workFolder: async () => (folder === undefined ? undefined : { folder }),
    ...(rows === undefined ? {} : { managedWorktrees: async () => rows }),
  }) as Pick<FerretsApi, 'workFolder' | 'managedWorktrees'>;
const projects = (rows: readonly ReturnType<typeof project>[]) => () =>
  ({ list: async () => rows }) satisfies Pick<ProjectsApi, 'list'>;

test('Ferrets exact finished managed worktree root is trusted, with no Projects port needed', async () => {
  expect(await trustedPromptFolder(ferrets(own, [managed]), () => undefined)('f1')).toBe(own);
});
for (const row of [
  { ...managed, origin: 'adopted' as const },
  { ...managed, removedAt: '2026-12-20T01:00:00Z' },
  { ...managed, unresolved: 'still creating' },
  { ...managed, path: '/work' },
])
  test(
    'an adopted, removed, unresolved or ancestor managed record grants nothing: ' + JSON.stringify(row),
    async () => {
      expect(await trustedPromptFolder(ferrets(own, [row]), () => undefined)('f1')).toBeUndefined();
    },
  );

test('a known projects own Git root is trusted exactly; a non-Git project folder is not', async () => {
  expect(
    await trustedPromptFolder(ferrets(), projects([project({ git: { commonDirectory: own + '/.git' } })]))('f1'),
  ).toBe(own);
  expect(await trustedPromptFolder(ferrets(), projects([project()]))('f1')).toBeUndefined();
});
test('registered nested repositories, their explicit checkout paths and external repositories are trusted by exact canonical name', async () => {
  for (const row of [
    project({ path: '/work', repos: [{ path: 'project' }] }),
    project({ path: '/work', repos: [{ path: 'first', checkouts: 2, checkoutPaths: ['first', 'project'] }] }),
    project({
      path: '/elsewhere',
      extraRepos: [{ path: own, commonDirectory: own + '/.git', addedAt: '2026-12-20T00:00:00Z' }],
    }),
    project({ repos: [{ path: '.' }] }),
  ])
    expect(await trustedPromptFolder(ferrets(), projects([row]))('f1')).toBe(own);
});
test('archived projects, an ancestor, a subfolder and another canonical spelling grant nothing', async () => {
  for (const row of [
    project({ archivedAt: '2026-12-20T01:00:00Z', git: { commonDirectory: own + '/.git' } }),
    project({ path: '/work', git: { commonDirectory: '/work/.git' } }),
    project({ path: own + '/sub', git: { commonDirectory: own + '/.git' } }),
    project({ path: '/work//project', git: { commonDirectory: own + '/.git' } }),
  ])
    expect(await trustedPromptFolder(ferrets(), projects([row]))('f1')).toBeUndefined();
});
test('a missing canonical work-folder fact or either optional registry leaves no permission', async () => {
  expect(
    await trustedPromptFolder(
      { workFolder: async () => undefined },
      projects([project({ git: { commonDirectory: own + '/.git' } })]),
    )('f1'),
  ).toBeUndefined();
  expect(await trustedPromptFolder(ferrets(own, undefined), () => undefined)('f1')).toBeUndefined();
});
test('failed work-folder or registry reads remain failures for the mechanical guard to refuse', async () => {
  const failure = async (): Promise<never> => {
    throw new Error('unreadable');
  };
  await expect(trustedPromptFolder({ workFolder: failure }, () => undefined)('f1')).rejects.toThrow('unreadable');
  await expect(trustedPromptFolder({ ...ferrets(), managedWorktrees: failure }, () => undefined)('f1')).rejects.toThrow(
    'unreadable',
  );
  await expect(trustedPromptFolder(ferrets(), () => ({ list: failure }))('f1')).rejects.toThrow('unreadable');
});
