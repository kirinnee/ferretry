import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import type { BoardProjectId } from '../../../contract/index.ts';
import { projectRepository } from '../../../daemon/adapters/project-repository.ts';

// No folder is read in these rows: a task with no registered project asks no repository of git.
const kernel = {
  spawn: {
    run: () => {
      throw new Error('git must not be asked');
    },
  },
  clock: { nowMs: () => 0 },
} as unknown as Pick<KernelPorts, 'spawn' | 'clock'>;

const listed =
  (...ids: string[]): (() => ProjectsApi) =>
  () =>
    ({ list: async () => ids.map(id => ({ id, path: `/work/${id}` })) }) as unknown as ProjectsApi;

/** A kernel whose git answers like a folder whose origin is `remote` (or fails when `remote` is undefined). */
const gitSays = (remote: string | undefined): Pick<KernelPorts, 'spawn' | 'clock'> =>
  ({
    spawn: {
      run: async () => ({
        stdout: remote === undefined ? '' : `${remote}\n`,
        stderr: '',
        exitCode: remote === undefined ? 1 : 0,
      }),
    },
    clock: { nowMs: () => 0 },
  }) as unknown as Pick<KernelPorts, 'spawn' | 'clock'>;

describe('the GitHub repository of a task project', () => {
  test('a registered project folder names the GitHub repository its origin names, and none when git names none', async () => {
    const listedP1 = listed('P1');
    expect(await projectRepository(listedP1, gitSays('git@github.com:pebble/garden.git'))('P1' as BoardProjectId)).toBe(
      'pebble/garden',
    );
    expect(
      await projectRepository(listedP1, gitSays('https://example.org/a/b.git'))('P1' as BoardProjectId),
    ).toBeNull();
    expect(await projectRepository(listedP1, gitSays(undefined))('P1' as BoardProjectId)).toBeNull();
  });

  test('a task with no project, an unknown project or no Projects plugin names none', async () => {
    const of = projectRepository(listed('P1'), kernel);
    expect(await of(undefined)).toBeNull();
    expect(await of('P9' as BoardProjectId)).toBeNull();
    expect(await projectRepository(() => undefined, kernel)('P1' as BoardProjectId)).toBeNull();
  });
});
