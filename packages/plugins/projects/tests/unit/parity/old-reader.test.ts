import { describe, expect, test } from 'bun:test';
import { defineState } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { z } from 'zod';
import { PROJECTS_STATE } from '../../../contract/index.ts';

/**
 * THE OLD READER OVER THE NEW LIST (a project may hold 500 repositories, it held 50): the registry is format 2 now. An older build
 * declares format 1 and allows 50 repositories in a project. Over a list of 60 it must REFUSE, with the sentence about a newer
 * Ferretry, and leave the file byte for byte as it was, also after it tries to change a project; and the step from format 1 keeps
 * every row. (A preview build updates by update.sh, which has no journal, so no walk shows this: this row does.)
 */
const OLD_STATE = defineState({
  name: 'projects',
  path: 'projects.json',
  store: 'json',
  format: 1,
  schema: z.looseObject({ format: z.literal(1), projects: z.array(z.unknown()) }),
});

const project = (repos: number) => ({
  id: '11111111-1111-4111-8111-111111111111',
  name: 'wide',
  path: '/work/wide',
  source: 'existing-folder',
  createdAt: '2026-01-01T00:00:00.000Z',
  repos: Array.from({ length: repos }, (_, n) => ({
    path: `g${String(n % 6)}/r${String(n)}`,
    remote: `https://github.com/octo/r${String(n)}`,
    provider: 'github',
  })),
});

describe('the registry of 60 repositories and the older build', () => {
  test('an older reader refuses the format 2 list as a newer Ferretry’s, and the file stays byte for byte, also after a try to change it', async () => {
    const folder = new MemoryStateFolder();
    const written = `${JSON.stringify({ format: 2, projects: [project(60)] }, null, 2)}\n`;
    folder.plant(PROJECTS_STATE, written);
    const old = folder.port([OLD_STATE]);
    const read = await old.read(OLD_STATE);
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.error.reason).toBe('higher_format');
      expect(read.error.sentence).toContain('format 2 is newer than 1');
    }
    const changed = await old.update(OLD_STATE, () => ({ format: 1 as const, projects: [] }));
    expect(changed.ok).toBe(false);
    expect(folder.raw(PROJECTS_STATE)).toBe(written);
  });

  test('the current reader takes a format 1 list of 60 whole: the step keeps every row and every repository', async () => {
    const folder = new MemoryStateFolder();
    folder.plant(PROJECTS_STATE, JSON.stringify({ format: 1, projects: [project(60)] }));
    const read = await folder.port([PROJECTS_STATE]).read(PROJECTS_STATE);
    expect(read.ok).toBe(true);
    if (read.ok) {
      const projects = read.value?.projects as { repos?: unknown[] }[] | undefined;
      expect(projects).toHaveLength(1);
      expect(projects?.[0]?.repos).toHaveLength(60);
    }
  });
});
