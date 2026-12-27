import { describe, expect, test } from 'bun:test';
import { fakeProjects, projectsConformance } from '../../contract/testing/index.ts';
import {
  CloneRepoRequestSchema,
  cloneAddressHasCredentials,
  isProjectsConnectAccount,
  isProjectsInsights,
  PROJECTS_APP_HOOKS,
  PROJECTS_CONNECT_ACCOUNT_HOOK,
  PROJECTS_INSIGHTS_HOOK,
  ProjectCloneUrlSchema,
  ProjectPathMustBeAbsoluteMessage,
  ProjectsFileSchema,
  RegisterProjectRequestSchema,
  RenameProjectRequestSchema,
  WorktreeMoveReportSchema,
} from '../../contract/index.ts';

projectsConformance('fakeProjects', () => fakeProjects());

describe('the fake home profile', () => {
  test('answers what it was given and nothing for any other project', async () => {
    const api = fakeProjects({ homeProfiles: { a: 'work' } });
    expect(await api.homeProfileOf('a' as never)).toBe('work');
    expect(await api.homeProfileOf('b' as never)).toBeUndefined();
  });
});

describe('projects wire schemas', () => {
  test('an ownership warning cannot carry a runnable repair command', () => {
    const path = '/work/linked';
    const command = 'git worktree repair';
    const reason = 'Cannot verify ownership.';
    expect(WorktreeMoveReportSchema.safeParse({ path, command }).success).toBe(true);
    expect(WorktreeMoveReportSchema.safeParse({ path, reason }).success).toBe(true);
    expect(WorktreeMoveReportSchema.safeParse({ path, command, reason }).success).toBe(false);
    expect(WorktreeMoveReportSchema.safeParse({ path }).success).toBe(false);
  });
  test('a relative path is refused with the one message both programs share', () => {
    const parsed = RegisterProjectRequestSchema.safeParse({ kind: 'existing-folder', path: 'alpha' });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0]?.message).toBe(ProjectPathMustBeAbsoluteMessage);
  });
  test('a clone address may use https, ssh or file only, and never a remote helper or an option host', () => {
    for (const bad of [
      'ext::sh -c id',
      'ssh::x',
      'https:/host/r',
      'https://-oProxy/r',
      'git://host/r',
      'file://host/r',
    ])
      expect(ProjectCloneUrlSchema.safeParse(bad).success).toBe(false);
    for (const good of ['https://host/r.git', 'ssh://git@host/r.git', 'file:///srv/r.git'])
      expect(ProjectCloneUrlSchema.safeParse(good).success).toBe(true);
  });
  test('R2: any parsed userinfo on an https address is refused, the username alone included; an ssh username is not', () => {
    for (const bad of [
      'https://tok@host.invalid/r.git',
      'https://user:@host.invalid/r.git',
      'https://:pw@host.invalid/r.git',
      'HTTPS://tok@host.invalid/r.git',
      'https:///tok@host.invalid/r.git',
      'https:////user:@host.invalid/r.git',
    ]) {
      expect(cloneAddressHasCredentials(bad)).toBe(true);
      expect(CloneRepoRequestSchema.safeParse({ url: bad }).success).toBe(false);
    }
    for (const good of ['https://host.invalid/r.git', 'ssh://git@host.invalid/r.git'])
      expect(CloneRepoRequestSchema.safeParse({ url: good }).success).toBe(true);
  });
  test('the stored file is format 2 (format 1 is upgraded on read, never accepted as is) and refuses an unknown field', () => {
    expect(ProjectsFileSchema.safeParse({ format: 2, projects: [] }).success).toBe(true);
    expect(ProjectsFileSchema.safeParse({ format: 1, projects: [] }).success).toBe(false);
    expect(ProjectsFileSchema.safeParse({ format: 2, projects: [], extra: true }).success).toBe(false);
  });
  test('the connect-account hook is read only from a value that has a panel to render', () => {
    expect(PROJECTS_APP_HOOKS[PROJECTS_CONNECT_ACCOUNT_HOOK]).toBe(isProjectsConnectAccount);
    expect(isProjectsConnectAccount({ panel: () => null })).toBe(true);
    for (const bad of [undefined, null, 'panel', {}, { panel: 1 }]) expect(isProjectsConnectAccount(bad)).toBe(false);
  });
  test('the insights hook is read only from a value with a title and a panel to render', () => {
    expect(PROJECTS_APP_HOOKS[PROJECTS_INSIGHTS_HOOK]).toBe(isProjectsInsights);
    expect(isProjectsInsights({ title: 'PRs & CI', panel: () => null })).toBe(true);
    for (const bad of [undefined, null, {}, { panel: () => null }, { title: 1, panel: () => null }, { title: 'x' }])
      expect(isProjectsInsights(bad)).toBe(false);
  });
});

describe('project settings (B5-19 S11)', () => {
  test('a rename is a trimmed, non-blank name and nothing else', () => {
    expect(RenameProjectRequestSchema.parse({ name: '  Beta ' })).toEqual({ name: 'Beta' });
    for (const bad of [
      {},
      { name: '' },
      { name: '  ' },
      { name: 3 },
      { name: 'ok', path: '/x' },
      { name: 'ok', id: 'y' },
    ])
      expect(RenameProjectRequestSchema.safeParse(bad).success).toBe(false);
  });
});
