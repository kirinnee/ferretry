import { describe, expect, test } from 'bun:test';
import type { LaunchPart } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import type { ProjectId, ProjectInfo } from '../../../contract/index.ts';
import {
  FOLDER_TOOLS_PART_ID,
  folderToolsParts,
  PROJECT_FOLDER_DIRENV_WORDS,
  PROJECT_FOLDER_WORDS,
  WORKTREE_DIRENV_WORDS,
} from '../../../daemon/features/folder-tools.ts';

const AT = '2026-12-19T09:00:00.000Z' as Instant;
const make = (id: string, path: string, extra: Partial<ProjectInfo> = {}): ProjectInfo => ({
  id: id as ProjectId,
  name: path.split('/').pop() ?? path,
  path,
  source: 'existing-folder',
  createdAt: AT,
  ...extra,
});

/** A project folder that is no repository (it holds `harbour` and `fern`), and a project that is one repository. */
const MEADOWS = make('11111111-1111-4111-8111-111111111111', '/work/meadows');
const LANTERN = make('22222222-2222-4222-8222-222222222222', '/work/lantern', {
  git: { commonDirectory: '/work/lantern/.git' },
});

const COMMONS: Readonly<Record<string, string>> = {
  '/work/meadows/harbour': '/work/meadows/harbour/.git',
  '/work/meadows/harbour/src': '/work/meadows/harbour/.git',
  '/work/lantern': '/work/lantern/.git',
  '/work/lantern-wt': '/work/lantern/.git',
};
const WORKTREES = new Set(['/work/lantern-wt']);

const source = (direnv: boolean) =>
  folderToolsParts({
    projects: async () => [MEADOWS, LANTERN],
    commonDirectoryOf: async folder => COMMONS[folder],
    linkedWorktree: async folder => WORKTREES.has(folder),
    direnvPresent: async () => direnv,
  });

const textsAt = async (folder: string, direnv: boolean): Promise<readonly string[]> =>
  (await source(direnv).parts({ folder } as never)).flatMap((part: LaunchPart) =>
    part.kind === 'instruction' ? [part.text] : [],
  );

describe('what a ferret is told about the tools of its folder', () => {
  test('a project folder with no repository of its own is told so, and how to run a repository’s commands', async () => {
    expect(await textsAt('/work/meadows', true)).toEqual([PROJECT_FOLDER_DIRENV_WORDS]);
    expect(PROJECT_FOLDER_DIRENV_WORDS).toContain('direnv exec <repository folder> <command>');
    expect(PROJECT_FOLDER_DIRENV_WORDS).toContain('ask the person');
    expect(PROJECT_FOLDER_DIRENV_WORDS).toContain('exit 127');
    // A folder of that project that is no repository either (a plain sub folder).
    expect(await textsAt('/work/meadows/notes', true)).toEqual([PROJECT_FOLDER_DIRENV_WORDS]);
  });

  test('a repository alone is told nothing, and neither is a folder inside one', async () => {
    expect(await textsAt('/work/lantern', true)).toEqual([]);
    expect(await textsAt('/work/meadows/harbour', true)).toEqual([]);
    expect(await textsAt('/work/meadows/harbour/src', true)).toEqual([]);
  });

  test('a linked worktree is told to run direnv allow there, when it passes, and to ask the person when it is refused', async () => {
    expect(await textsAt('/work/lantern-wt', true)).toEqual([WORKTREE_DIRENV_WORDS]);
    expect(WORKTREE_DIRENV_WORDS).toContain(
      'it passes when the file is the one the person allowed in the main checkout',
    );
    expect(WORKTREE_DIRENV_WORDS).toContain('If that is refused, ask the person');
  });

  test('without direnv on this computer nothing says direnv: a project folder speaks only of the folder, a worktree says nothing', async () => {
    expect(await textsAt('/work/meadows', false)).toEqual([PROJECT_FOLDER_WORDS]);
    expect(PROJECT_FOLDER_WORDS.toLowerCase()).not.toContain('direnv');
    expect(PROJECT_FOLDER_WORDS).toContain('exit 127');
    expect(await textsAt('/work/lantern-wt', false)).toEqual([]);
  });

  test('a project that is a repository is told nothing when Git cannot answer for its folder', async () => {
    const blind = folderToolsParts({
      projects: async () => [MEADOWS, LANTERN],
      commonDirectoryOf: async () => undefined,
      linkedWorktree: async () => false,
      direnvPresent: async () => true,
    });
    expect(await blind.parts({ folder: '/work/lantern' } as never)).toEqual([]);
    expect(await blind.parts({ folder: '/work/lantern/src' } as never)).toEqual([]);
    expect(await blind.parts({ folder: '/work/meadows' } as never)).toHaveLength(1);
  });

  test('a worktree is told direnv only if it has an .envrc', () => {
    expect(WORKTREE_DIRENV_WORDS).toContain('if it has an .envrc');
  });

  test('a folder no project holds is told nothing', async () => {
    expect(await textsAt('/elsewhere/docs', true)).toEqual([]);
  });

  test('the part is one instruction under one name, and short enough for a launch record and a prompt', async () => {
    const parts = await source(true).parts({ folder: '/work/meadows' } as never);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ kind: 'instruction', id: FOLDER_TOOLS_PART_ID });
    expect(FOLDER_TOOLS_PART_ID.length).toBeLessThanOrEqual(120);
    for (const words of [PROJECT_FOLDER_WORDS, PROJECT_FOLDER_DIRENV_WORDS, WORKTREE_DIRENV_WORDS])
      expect(words.length).toBeLessThanOrEqual(500);
  });

  test('a failing Git or direnv question leaves the launch as it was: the sentence for a folder without direnv', async () => {
    const broken = folderToolsParts({
      projects: async () => [MEADOWS],
      commonDirectoryOf: async () => {
        throw new Error('git is gone');
      },
      linkedWorktree: async () => false,
      direnvPresent: async () => {
        throw new Error('no which');
      },
    });
    const parts = await broken.parts({ folder: '/work/meadows' } as never);
    expect(parts).toEqual([{ kind: 'instruction', id: FOLDER_TOOLS_PART_ID, text: PROJECT_FOLDER_WORDS }]);
  });
});
