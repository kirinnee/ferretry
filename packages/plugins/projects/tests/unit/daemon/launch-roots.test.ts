import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import type { ProjectId, ProjectInfo, ProjectSettings } from '../../../contract/index.ts';
import { launchRoots } from '../../../daemon/features/launch-roots.ts';
import type { ProjectRegistry } from '../../../daemon/lib/registry.ts';

const AT = '2026-12-19T09:00:00.000Z' as Instant;
const make = (id: string, path: string, extra: Partial<ProjectInfo> = {}): ProjectInfo => ({
  id: id as ProjectId,
  name: path.split('/').pop() ?? path,
  path,
  source: 'existing-folder',
  createdAt: AT,
  ...extra,
});

const BROAD = make('44444444-4444-4444-8444-444444444444', '/home/k');
const REPO = make('66666666-6666-4666-8666-666666666666', '/work/repo', {
  git: { commonDirectory: '/work/repo/.git' },
});

/** Only the REPO project asks for secure browsing; Git answers for the one hand-made work tree. */
const roots = (common: (folder: string) => Promise<string | undefined>) =>
  launchRoots(
    { list: async () => [BROAD, REPO] } as unknown as ProjectRegistry,
    id => (id === REPO.id ? ({ browser: { secure: true } } as ProjectSettings) : undefined),
    common,
  );

describe('the secure-browser default a started folder gets', () => {
  const gitSays = async (folder: string) => (folder === '/home/k/scratch/wt' ? '/work/repo/.git' : undefined);

  test('a work tree made by hand under a broad project takes its repository project’s default', async () => {
    expect(await roots(gitSays).secureBrowser?.(['/home/k/scratch/wt'])).toBe(true);
  });

  test('a folder in no repository stays with the project that holds it, and a folder nobody owns has no default', async () => {
    expect(await roots(gitSays).secureBrowser?.(['/home/k/docs'])).toBe(false);
    expect(await roots(gitSays).secureBrowser?.(['/work/repo/src'])).toBe(true);
    expect(await roots(gitSays).secureBrowser?.(['/nowhere'])).toBe(false);
  });

  test('either spelling of the folder is enough, and a Git that fails is just no repository', async () => {
    expect(await roots(gitSays).secureBrowser?.(['/tmp/link', '/work/repo'])).toBe(true);
    const broken = async (): Promise<string | undefined> => {
      throw new Error('git is gone');
    };
    expect(await roots(broken).secureBrowser?.(['/home/k/scratch/wt'])).toBe(false);
  });
});

describe('the project a ferret the owner starts is stamped with', () => {
  const gitSays = async (folder: string) => (folder === '/home/k/scratch/wt' ? '/work/repo/.git' : undefined);

  test('a work tree made by hand takes its repository project, never the broad one that only holds the path', async () => {
    expect(await roots(gitSays).projectOfFolder?.('/home/k/scratch/wt')).toBe(REPO.id);
    expect(await roots(gitSays).projectOfFolder?.('/work/repo/src')).toBe(REPO.id);
  });

  test('a folder only the broad project holds is the broad project’s; nobody’s folder has none', async () => {
    expect(await roots(gitSays).projectOfFolder?.('/home/k/docs')).toBe(BROAD.id);
    expect(await roots(gitSays).projectOfFolder?.('/nowhere')).toBeUndefined();
  });

  test('a Git that fails is just no repository', async () => {
    const broken = async (): Promise<string | undefined> => {
      throw new Error('git is gone');
    };
    expect(await roots(broken).projectOfFolder?.('/home/k/scratch/wt')).toBe(BROAD.id);
  });

  test('two projects tied for one repository are nobody’s decision: no project', async () => {
    const twin = make('77777777-7777-4777-8777-777777777777', '/work/repo-twin', {
      git: { commonDirectory: '/work/repo/.git' },
    });
    const tied = launchRoots(
      { list: async () => [REPO, twin] } as unknown as ProjectRegistry,
      () => undefined,
      async () => '/work/repo/.git',
    );
    expect(await tied.projectOfFolder?.('/somewhere/wt')).toBeUndefined();
  });
});
