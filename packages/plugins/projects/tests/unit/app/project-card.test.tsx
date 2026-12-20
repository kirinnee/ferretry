import { describe, expect, it } from 'bun:test';
import { mount, must } from '@ferretry/app/testing';
import { ProjectInfoSchema } from '../../../contract/index.ts';
import { groupProjects, type MachineProjects } from '../../../app/lib/machine-groups.ts';
import { chipLabel, ProjectCard, projectCardActivity, projectCardMeta } from '../../../app/views/project-card.tsx';

const project = (extra: Record<string, unknown> = {}) =>
  ProjectInfoSchema.parse({
    id: '00000000-0000-4000-8000-000000000001',
    name: 'site',
    path: '/work/site',
    source: 'existing-folder',
    createdAt: '2026-08-01T10:00:00.000Z',
    ...extra,
  });
const repo = (remote: string) => ({ path: '.', remote, provider: 'github' });

describe('projectCardMeta', () => {
  it('says the repository when one is known, else the folder name, never the full path', () => {
    expect(projectCardMeta(project({ repos: [repo('https://github.com/fake-org/site.git')] }), 0)).toBe(
      'fake-org/site',
    );
    expect(projectCardMeta(project(), 0)).toBe('site');
    expect(projectCardMeta(project({ path: '/work/site/' }), 0)).toBe('site');
  });

  it('says a remote that is not an address as it is written, and another host with its host', () => {
    expect(projectCardMeta(project({ repos: [repo('git@host:owner/name')] }), 0)).toBe('git@host:owner/name');
    expect(projectCardMeta(project({ repos: [repo('https://gitlab.example/a/b.git')] }), 0)).toBe('gitlab.example/a/b');
  });

  it('counts the other repositories and the active ferrets', () => {
    const two = project({ repos: [repo('https://github.com/a/one'), repo('https://github.com/a/two')] });
    expect(projectCardMeta(two, 1)).toBe('a/one + 1 more · 1 ferret');
    expect(projectCardMeta(project(), 3)).toBe('site · 3 ferrets');
  });
});

describe('projectCardActivity', () => {
  it('says when the project was last active, and nothing without an activity time or a clock', () => {
    const at = '2026-08-01T10:00:00.000Z';
    const now = Date.parse(at) + 3 * 3_600_000;
    expect(projectCardActivity(project({ lastActivity: at }), now)).toBe('Active 3h ago');
    expect(projectCardActivity(project({ lastActivity: at }), Date.parse(at))).toBe('Active now');
    expect(projectCardActivity(project(), now)).toBeUndefined();
    expect(projectCardActivity(project({ lastActivity: at }), 0)).toBeUndefined();
  });
});

describe('ProjectCard: the folder is gone', () => {
  const card = (folderMissing: boolean | undefined) => (
    <ul>
      <ProjectCard
        activeFerrets={0}
        href="/d/d1/projects/p1"
        project={project()}
        {...(folderMissing === undefined ? {} : { folderMissing })}
      />
    </ul>
  );

  it('offers "Find the folder" (the project page) instead of a start, and keeps the pin', async () => {
    const went: string[] = [];
    const gone = await mount(
      <ul>
        <ProjectCard
          activeFerrets={0}
          daemon="d1"
          folderMissing
          href="/d/d1/projects/p1"
          onNavigate={to => went.push(to)}
          onTogglePin={() => {}}
          project={project()}
        />
      </ul>,
    );
    const find = must(gone.container.querySelector('[data-project-find-folder]'), 'Find the folder');
    expect(find.textContent).toBe('Find the folder');
    expect(find.getAttribute('href')).toBe('/d/d1/projects/p1');
    expect(gone.container.querySelector('[data-project-start]'), 'no start in a folder that is not there').toBeNull();
    expect(gone.container.querySelector('[data-project-pin]')).not.toBeNull();
    await gone.unmount();
    const there = await mount(card(false));
    expect(there.container.querySelector('[data-project-find-folder]')).toBeNull();
    await there.unmount();
  });

  it('says "Folder not found" on the row when the folder is not on the machine, and nothing when it is', async () => {
    const gone = await mount(card(true));
    expect(gone.container.querySelector('[data-project-folder-missing]')?.textContent).toBe('Folder not found');
    expect(gone.container.querySelector('[data-project-folder-missing]')?.getAttribute('data-tone')).toBe('warn');
    await gone.unmount();
    for (const present of [false, undefined]) {
      const there = await mount(card(present));
      expect(there.container.querySelector('[data-project-folder-missing]')).toBeNull();
      await there.unmount();
    }
  });
});

describe('ProjectCard', () => {
  it('is one link to the project page, with a start icon that goes to New ferret with the folder', async () => {
    const went: string[] = [];
    const mounted = await mount(
      <ul>
        <ProjectCard
          activeFerrets={0}
          daemon="d1"
          href="/d/d1/projects/p1"
          now={Date.parse('2026-08-01T13:00:00.000Z')}
          onNavigate={to => went.push(to)}
          project={project({ lastActivity: '2026-08-01T10:00:00.000Z' })}
        />
      </ul>,
    );
    const links = [...mounted.container.querySelectorAll('a')].map(a => a.getAttribute('href'));
    expect(links, 'the whole row is the one Open target: no Open button').toEqual(['/d/d1/projects/p1']);
    expect(mounted.container.querySelector('[data-project-activity]')?.textContent).toBe('Active 3h ago');
    const start = must(mounted.container.querySelector('[data-project-start]'), 'the start icon');
    expect(start.getAttribute('aria-label')).toBe('Start a ferret in site');
    expect(start.textContent, 'an icon, no words').toBe('');
    (start as HTMLButtonElement).click();
    expect(went).toEqual(['/d/d1/new?folder=%2Fwork%2Fsite']);
    await mounted.unmount();
  });

  it('draws plain text and no actions where there is nowhere to go (a harness frame)', async () => {
    const mounted = await mount(
      <ul>
        <ProjectCard activeFerrets={0} project={project()} />
      </ul>,
    );
    expect(mounted.container.querySelector('a')).toBeNull();
    expect(mounted.container.querySelector('button')).toBeNull();
    expect(must(mounted.container.querySelector('h3'), 'the title').textContent).toBe('site');
    await mounted.unmount();
  });
});

const ID_B = '00000000-0000-4000-8000-000000000002';
const remote = [{ path: '.', remote: 'https://github.com/fake-org/site' }];
const machines = (over: Partial<MachineProjects> = {}): readonly MachineProjects[] => [
  { daemon: 'laptop', machine: 'laptop', reachable: true, readAt: 1, projects: [project({ repos: remote })] },
  {
    daemon: 'box',
    machine: 'box',
    reachable: true,
    readAt: 1,
    projects: [project({ id: ID_B, repos: remote })],
    ...over,
  },
];

describe('chipLabel', () => {
  const chip = (reachable: boolean, lastSeenAt: number | null, over: Record<string, unknown> = {}) =>
    ({ machine: 'box', reachable, lastSeenAt, daemon: 'box', here: false, project: project(over) }) as never;

  it('is the machine’s name, and for one that does not answer, when it was last heard from', () => {
    expect(chipLabel(chip(true, 1), 0)).toBe('box');
    expect(chipLabel(chip(false, 1000), 1000 + 5 * 60_000)).toBe('box · seen 5m ago');
    expect(chipLabel(chip(false, null), 0)).toBe('box · offline');
    expect(chipLabel(chip(true, 1, { archivedAt: '2026-09-01T10:00:00.000Z' }), 0)).toBe('box · archived');
  });
});

describe('ProjectCard machine chips', () => {
  it('draws one chip per machine, this one marked, and each opens that machine’s own project', async () => {
    const went: string[] = [];
    const [group] = groupProjects(machines(), 'laptop');
    const mounted = await mount(
      <ul>
        <ProjectCard
          activeFerrets={0}
          daemon="laptop"
          group={group}
          href="/d/laptop/projects/p1"
          now={5}
          onNavigate={to => went.push(to)}
          project={project({ repos: remote })}
        />
      </ul>,
    );
    const chips = [...mounted.container.querySelectorAll('[data-machine-chip]')] as HTMLAnchorElement[];
    expect(chips.map(chip => [chip.dataset.machineChip, chip.getAttribute('href'), chip.dataset.tone])).toEqual([
      ['laptop', '/d/laptop/projects/00000000-0000-4000-8000-000000000001', 'accent'],
      ['box', `/d/box/projects/${ID_B}`, undefined],
    ]);
    chips[1]?.click();
    expect(went).toEqual([`/d/box/projects/${ID_B}`]);
    await mounted.unmount();
  });

  it('greys a chip for a machine that does not answer, with its age', async () => {
    const [group] = groupProjects(machines({ reachable: false, readAt: 1000 }), 'laptop');
    const mounted = await mount(
      <ul>
        <ProjectCard activeFerrets={0} group={group} now={1000 + 2 * 3_600_000} project={project({ repos: remote })} />
      </ul>,
    );
    const away = must(mounted.container.querySelector('[data-machine-chip="box"]'), 'the box chip');
    expect(away.getAttribute('data-reachable')).toBe('false');
    expect(away.textContent).toBe('box · seen 2h ago');
    await mounted.unmount();
  });

  it('draws no chips for a project that lives on this machine only', async () => {
    const [group] = groupProjects([machines()[0] as MachineProjects], 'laptop');
    const mounted = await mount(
      <ul>
        <ProjectCard activeFerrets={0} group={group} project={project({ repos: remote })} />
      </ul>,
    );
    expect(mounted.container.querySelector('[data-project-machines]')).toBeNull();
    await mounted.unmount();
  });
});
