import { describe, expect, test } from 'bun:test';
import { projectGroup } from '@ferretry/core-ferrets/contract';
import {
  activeProjectFerrets,
  type FerretRow,
  ferretOpening,
  projectFerrets,
  readFerrets,
} from '../../../app/lib/ferrets.ts';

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

describe('ferretOpening: which ferret opens a project file, and the path it is given', () => {
  const project = { id: REGISTRY.id, path: '/work/app', extraRepos: [{ path: '/elsewhere/attached' }] };
  const worktrees = `/home/k/app-worktrees/${projectGroup(project)}/feature`;
  const ferrets = [
    row('web', '/work/app/packages/web', '2026-08-05T00:00:00.000Z'),
    row('attached', '/elsewhere/attached', '2026-08-04T00:00:00.000Z'),
    row('managed', worktrees, '2026-08-03T00:00:00.000Z'),
    row('root', '/work/app/', '2026-08-01T00:00:00.000Z'),
  ];
  const opening = (file: string) => {
    const found = ferretOpening(project.path, file, ferrets);
    return found === undefined ? undefined : [found.ferret.id, found.path];
  };

  test('a ferret in a NESTED folder is given the path relative to its own folder, not the project’s', () => {
    // The old behaviour sent 'packages/web/README.md', which the ferret reads as /work/app/packages/web/packages/web/README.md.
    expect(opening('packages/web/README.md')).toEqual(['web', 'README.md']);
    expect(opening('packages/web/src/a/b.ts')).toEqual(['web', 'src/a/b.ts']);
  });

  test('a file outside the nested ferret’s folder goes to a ferret that contains it, with the project-relative path', () => {
    expect(opening('packages/api/index.ts')).toEqual(['root', 'packages/api/index.ts']);
    // A sibling folder that merely shares a name prefix is not inside it.
    expect(opening('packages/web-extra/x.ts')).toEqual(['root', 'packages/web-extra/x.ts']);
  });

  test('an attached repository’s ferret and a managed worktree’s ferret hold other files and are never used', () => {
    const only = ferrets.filter(ferret => ferret.id === 'attached' || ferret.id === 'managed');
    expect(ferretOpening(project.path, 'README.md', only)).toBeUndefined();
    expect(ferretOpening(project.path, 'packages/web/README.md', only)).toBeUndefined();
  });

  test('nothing opens when no ferret’s folder contains the file, or there is no ferret', () => {
    expect(ferretOpening(project.path, 'README.md', [ferrets[0] as FerretRow])).toBeUndefined();
    expect(ferretOpening(project.path, 'README.md', [])).toBeUndefined();
  });
});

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
    expect(ferretOpening('/work/registry', 'README.md', rows)).toBeUndefined();
  });
});
