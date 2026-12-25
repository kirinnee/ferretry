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

describe('the GitHub repository of a task project', () => {
  test('a task with no project, an unknown project or no Projects plugin names none', async () => {
    const of = projectRepository(listed('P1'), kernel);
    expect(await of(undefined)).toBeNull();
    expect(await of('P9' as BoardProjectId)).toBeNull();
    expect(await projectRepository(() => undefined, kernel)('P1' as BoardProjectId)).toBeNull();
  });
});
