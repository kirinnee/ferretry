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

test('a folder is called by the project that holds it, by either spelling, and one nobody owns has no name', async () => {
  const none = roots(async () => undefined);
  expect(await none.projectName?.(['/tmp/link', '/work/repo/src'])).toBe('repo');
  expect(await none.projectName?.(['/nowhere'])).toBeUndefined();
});
