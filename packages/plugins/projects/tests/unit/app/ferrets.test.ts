import { describe, expect, test } from 'bun:test';
import { projectGroup } from '@ferretry/core-ferrets/contract';
import { activeProjectFerrets, type FerretRow, projectFerrets, readFerrets } from '../../../app/lib/ferrets.ts';

const row = (id: string, folder: string, stateAt: string, state: FerretRow['state'] = 'working'): FerretRow => ({
  id,
  name: id,
  harness: 'claude-code',
  folder,
  state,
  stateAt,
});

const REGISTRY = { id: '11111111-1111-4111-8111-111111111111', path: '/work/registry' };
const OTHER = { id: '22222222-2222-4222-8222-222222222222', path: '/work/other' };

describe('project detail model', () => {
  test('derives the project’s ferret set from the daemon’s membership, newest change first', () => {
    const set = projectFerrets(
      REGISTRY,
      [REGISTRY, OTHER],
      [
        row('older', '/work/registry', '2026-08-01T00:00:00.000Z'),
        row('newer', '/work/registry/', '2026-08-03T00:00:00.000Z'),
        row('nested', '/work/registry/packages/app', '2026-08-04T00:00:00.000Z'),
        row('elsewhere', '/work/other', '2026-08-05T00:00:00.000Z'),
      ],
    );

    expect(set.map(ferret => ferret.id)).toEqual(['nested', 'newer', 'older']);
  });

  test('counts a ferret in an attached repository, a repository nested in it, or a managed worktree folder', () => {
    const project = {
      ...REGISTRY,
      extraRepos: [{ path: '/elsewhere/attached' }],
    };
    const worktrees = `/home/k/registry-worktrees/${projectGroup(project)}/feature`;
    const set = projectFerrets(
      project,
      [project, OTHER],
      [
        row('attached', '/elsewhere/attached', '2026-08-01T00:00:00.000Z'),
        row('in-attached', '/elsewhere/attached/packages/x', '2026-08-02T00:00:00.000Z'),
        row('managed', worktrees, '2026-08-03T00:00:00.000Z'),
        row('not-ours', '/elsewhere/attached-not', '2026-08-04T00:00:00.000Z'),
      ],
    );

    expect(set.map(ferret => ferret.id)).toEqual(['managed', 'in-attached', 'attached']);
  });

  test('gives a folder held by a deeper project to that project only', () => {
    const inner = { id: '33333333-3333-4333-8333-333333333333', path: '/work/registry/inner' };
    const ferrets = [row('f', '/work/registry/inner/src', '2026-08-01T00:00:00.000Z')];

    expect(projectFerrets(REGISTRY, [REGISTRY, inner], ferrets)).toEqual([]);
    expect(projectFerrets(inner, [REGISTRY, inner], ferrets).map(ferret => ferret.id)).toEqual(['f']);
  });

  test('keeps the active projection derived from that set: a stopped ferret is not active', () => {
    const set = projectFerrets(
      REGISTRY,
      [REGISTRY],
      [
        row('active', '/work/registry', '2026-08-01T00:00:00.000Z', 'idle'),
        row('finished', '/work/registry', '2026-08-02T00:00:00.000Z', 'stopped'),
      ],
    );

    expect(activeProjectFerrets(set).map(ferret => ferret.id)).toEqual(['active']);
  });
});

describe('a ferret on a linked machine, which has no folder here', () => {
  test('is read with the others and filed under no project', async () => {
    const linked = { ...row('far', '', '2026-08-01T00:00:00.000Z'), folder: undefined, machine: 'h1' };
    const rows = await readFerrets({ call: async () => [linked] } as never);
    expect(rows.map(each => each.id)).toEqual(['far']);
    expect(projectFerrets(REGISTRY, [REGISTRY, OTHER], rows)).toEqual([]);
  });
});
