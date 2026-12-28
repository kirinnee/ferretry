import { describe, expect, it } from 'bun:test';
import { type ProjectInfo, ProjectInfoSchema } from '../../../contract/index.ts';
import {
  groupProjects,
  type MachineProjects,
  projectAddresses,
  repoAddress,
  showsChips,
} from '../../../app/lib/machine-groups.ts';

let counter = 0;
const project = (name: string, remotes: readonly (string | undefined)[] = []): ProjectInfo => {
  counter += 1;
  return ProjectInfoSchema.parse({
    id: `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
    name,
    path: `/work/${name}`,
    source: 'existing-folder',
    createdAt: '2026-08-01T10:00:00.000Z',
    ...(remotes.length === 0
      ? {}
      : { repos: remotes.map((remote, index) => ({ path: index === 0 ? '.' : `r${index}`, remote })) }),
  });
};

const machine = (
  daemon: string,
  projects: readonly ProjectInfo[] | null,
  over: Partial<MachineProjects> = {},
): MachineProjects => ({ daemon, machine: daemon, reachable: true, projects, readAt: 1000, ...over });

describe('repoAddress', () => {
  it('reads one address however it was spelled: host, owner and name, lower case, no .git, no trailing slash', () => {
    expect(repoAddress('https://github.com/Fake-Org/Site.git')).toBe('github.com/fake-org/site');
    expect(repoAddress('https://GitHub.com/fake-org/site/')).toBe('github.com/fake-org/site');
    expect(repoAddress('https://gitlab.example/a/b/c')).toBe('gitlab.example/a/b/c');
  });

  it('is nothing for a missing remote, one that is not an absolute address, or one with no path', () => {
    expect(repoAddress(undefined)).toBeUndefined();
    expect(repoAddress('not a url')).toBeUndefined();
    expect(repoAddress('https://github.com/')).toBeUndefined();
    expect(repoAddress('file:///')).toBeUndefined();
  });
});

describe('projectAddresses', () => {
  it('lists every repo address once and skips repos with none', () => {
    const found = projectAddresses(
      project('site', ['https://github.com/o/a', 'https://github.com/O/a.git', undefined, 'https://github.com/o/b']),
    );
    expect([...found]).toEqual(['github.com/o/a', 'github.com/o/b']);
    expect(projectAddresses(project('none')).size).toBe(0);
  });
});

/** A project that holds repositories from elsewhere, each with the remote it was added with (or none). */
const withExtras = (
  name: string,
  remotes: readonly (string | undefined)[],
  inside: readonly string[] = [],
): ProjectInfo =>
  ProjectInfoSchema.parse({
    ...project(name, inside),
    extraRepos: remotes.map((remote, index) => ({
      path: `/srv/${name}-${String(index)}`,
      commonDirectory: `/srv/${name}-${String(index)}/.git`,
      addedAt: '2026-12-19T00:00:00.000Z',
      ...(remote === undefined ? {} : { remote }),
    })),
  });

describe('a repository from elsewhere takes part in the same-project match', () => {
  it('counts its remote beside the repositories inside the folder, and skips one with no readable remote', () => {
    const held = withExtras(
      'site',
      ['https://github.com/o/lib', undefined, 'https://github.com/o/LIB.git'],
      ['https://github.com/o/site'],
    );
    expect([...projectAddresses(held)]).toEqual(['github.com/o/site', 'github.com/o/lib']);
  });

  it('puts the same project on two machines in ONE row when they share only a repository from elsewhere', () => {
    const laptop = withExtras('lantern', ['https://github.com/o/lantern']);
    const box = project('lantern-box', ['https://github.com/O/lantern.git']);
    const rows = groupProjects([machine('box', [box]), machine('laptop', [laptop])], 'laptop');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.chips.map(chip => chip.daemon)).toEqual(['laptop', 'box']);
  });

  it('keeps apart two projects whose repositories from elsewhere share nothing', () => {
    const a = withExtras('a', ['https://github.com/o/one']);
    const b = withExtras('b', ['https://github.com/o/two']);
    expect(groupProjects([machine('x', [a]), machine('y', [b])], 'x')).toHaveLength(2);
  });
});

describe('groupProjects', () => {
  it('draws the same project on two machines as ONE row with a chip each, this machine first', () => {
    const laptop = project('lantern', ['https://github.com/o/lantern']);
    const box = project('lantern-box', ['https://github.com/O/lantern.git']);
    const rows = groupProjects([machine('box', [box]), machine('laptop', [laptop])], 'laptop');

    expect(rows).toHaveLength(1);
    expect(rows[0]?.chips.map(chip => [chip.daemon, chip.here])).toEqual([
      ['laptop', true],
      ['box', false],
    ]);
    expect(rows[0]?.primary.project).toBe(laptop);
    expect(showsChips(rows[0] as never)).toBe(true);
  });

  it('keeps every other machine in the daemon list’s order after this one', () => {
    const address = ['https://github.com/o/x'];
    const rows = groupProjects(
      [
        machine('c', [project('x', address)]),
        machine('a', [project('x', address)]),
        machine('b', [project('x', address)]),
      ],
      'b',
    );
    expect(rows[0]?.chips.map(chip => chip.daemon)).toEqual(['b', 'c', 'a']);
  });

  it('draws the same rows whichever machine reads them, and only the order follows the reader', () => {
    const one = project('one', ['https://github.com/o/one']);
    const two = project('two', ['https://github.com/o/two']);
    const oneElsewhere = project('one', ['https://github.com/o/one']);
    const machines = [machine('a', [one, two]), machine('b', [oneElsewhere])];
    const fromA = groupProjects(machines, 'a');
    const fromB = groupProjects(machines, 'b');

    const shape = (rows: ReturnType<typeof groupProjects>) =>
      rows
        .map(row =>
          row.chips
            .map(chip => chip.project.id)
            .sort()
            .join('+'),
        )
        .sort();
    expect(shape(fromA)).toEqual(shape(fromB));
    expect(fromA.map(row => row.primary.project.name)).toEqual(['one', 'two']);
    expect(fromB.map(row => row.primary.project.name)).toEqual(['one', 'two']);
    expect(fromB[0]?.primary.daemon).toBe('b');
  });

  it('never groups a project with no GitHub address, not even one with the same name', () => {
    const rows = groupProjects([machine('laptop', [project('notes')]), machine('box', [project('notes')])], 'laptop');
    expect(rows.map(row => row.chips.length)).toEqual([1, 1]);
    expect(showsChips(rows[0] as never)).toBe(false);
  });

  it('joins when one address set is inside the other, and a repo with no address never joins', () => {
    const a = project('a', ['https://github.com/o/one', 'https://github.com/o/two']);
    const b = project('b', ['https://github.com/o/two', undefined]);
    const c = project('c', [undefined]);
    const rows = groupProjects([machine('x', [a, c]), machine('y', [b])], 'x');
    expect(rows.map(row => row.chips.map(chip => chip.project.name))).toEqual([['a', 'b'], ['c']]);
  });

  it('does not bridge: a superset joins the row of its first member only, and a project sharing nothing with that member stays out', () => {
    const x = 'https://github.com/o/x';
    const y = 'https://github.com/o/y';
    // Machine a is read first: P1 {x} opens the row; P2 {x,y} contains it and joins; P3 {y} shares nothing with {x}.
    const p1 = project('p1', [x]);
    const p2 = project('p2', [x, y]);
    const p3 = project('p3', [y]);
    const rows = groupProjects([machine('a', [p1]), machine('b', [p2]), machine('c', [p3])], 'a');
    expect(rows.map(row => row.chips.map(chip => chip.project.name))).toEqual([['p1', 'p2'], ['p3']]);
  });

  it('keeps two different projects apart when a folder of many repos holds both', () => {
    const x = 'https://github.com/o/x';
    const y = 'https://github.com/o/y';
    const z = 'https://github.com/o/z';
    // Two partly overlapping sets are neither equal nor nested, so they never join, whichever machine is read first.
    const left = project('left', [x, y]);
    const right = project('right', [y, z]);
    const rows = groupProjects([machine('a', [left]), machine('b', [right])], 'a');
    expect(rows.map(row => row.chips.map(chip => chip.project.name))).toEqual([['left'], ['right']]);
  });

  it('joins a project whose set equals the first member’s, and a folder of many repos with the single repo inside it', () => {
    const x = 'https://github.com/o/x';
    const y = 'https://github.com/o/y';
    const folder = project('workspace', [x, y]);
    const single = project('x-only', [x]);
    const same = project('workspace-too', [y, x]);
    const rows = groupProjects([machine('a', [folder]), machine('b', [single]), machine('c', [same])], 'a');
    expect(rows.map(row => row.chips.map(chip => chip.project.name))).toEqual([
      ['workspace', 'x-only', 'workspace-too'],
    ]);
  });

  it('holds at most one project per machine in a row: a second one on a machine stays its own row', () => {
    const first = project('first', ['https://github.com/o/shared']);
    const second = project('second', ['https://github.com/o/shared']);
    const elsewhere = project('elsewhere', ['https://github.com/o/shared']);
    const rows = groupProjects([machine('a', [first, second]), machine('b', [elsewhere])], 'a');
    expect(rows.map(row => row.chips.map(chip => `${chip.daemon}:${chip.project.name}`))).toEqual([
      ['a:first', 'b:elsewhere'],
      ['a:second'],
    ]);
  });

  it('draws a project that only another machine holds, with its chip, and opens that machine’s copy', () => {
    const remote = project('far', ['https://github.com/o/far']);
    const rows = groupProjects([machine('laptop', []), machine('box', [remote])], 'laptop');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.primary.daemon).toBe('box');
    expect(showsChips(rows[0] as never)).toBe(true);
  });

  it('greys an unreachable machine’s chip and keeps when it was last read; a never-read machine adds nothing', () => {
    const near = project('site', ['https://github.com/o/site']);
    const far = project('site', ['https://github.com/o/site']);
    const rows = groupProjects(
      [
        machine('laptop', [near]),
        machine('box', [far], { reachable: false, readAt: 4242 }),
        machine('new', null, { readAt: null }),
      ],
      'laptop',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.chips.map(chip => [chip.daemon, chip.reachable, chip.lastSeenAt])).toEqual([
      ['laptop', true, 1000],
      ['box', false, 4242],
    ]);
  });

  it('answers no rows when no machine holds a project, and when this machine is not among them', () => {
    expect(groupProjects([], 'laptop')).toEqual([]);
    const only = project('solo', ['https://github.com/o/solo']);
    const rows = groupProjects([machine('box', [only])], 'laptop');
    expect(rows[0]?.primary.daemon).toBe('box');
    expect(rows[0]?.key).toBe(`box/${only.id}`);
  });
});
