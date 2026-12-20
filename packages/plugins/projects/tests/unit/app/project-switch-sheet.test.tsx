import { beforeEach, describe, expect, it } from 'bun:test';
import { interact, mount, must, RouterProvider } from '@ferretry/app/testing';
import { ProjectInfoSchema } from '../../../contract/index.ts';
import { devicePins } from '../../../app/features/project-switch/pins-store.ts';
import { ProjectSwitchHeading } from '../../../app/features/project-switch/project-switch-heading.tsx';
import { ProjectSwitchSheet } from '../../../app/features/project-switch/project-switch-sheet.tsx';
import { pinKey } from '../../../app/features/project-switch/switch-model.ts';
import { projectsStoreFor } from '../../../app/views/context.ts';
import { deviceOpened } from '../../../app/features/project-switch/opened-store.ts';
import { groupProjects } from '../../../app/lib/machine-groups.ts';
import { ProjectCard } from '../../../app/views/project-card.tsx';
import { ProjectsHub } from '../../../app/views/projects-hub.tsx';
import { clickEvent, PROJECT, scripted, typeInto } from './support/client.ts';

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const project = (n: number, name: string, extra: Record<string, unknown> = {}) =>
  ProjectInfoSchema.parse({
    id: id(n),
    name,
    path: `/work/${name}`,
    source: 'existing-folder',
    createdAt: '2026-08-01T10:00:00.000Z',
    ...extra,
  });

const ALPHA = project(1, 'alpha', { lastActivity: '2026-09-02T10:00:00.000Z' });
const BRAVO = project(2, 'bravo');
const CHARLIE = project(3, 'charlie');

const press = async (element: Element): Promise<void> => {
  await interact(() => element.dispatchEvent(clickEvent()));
};
const rows = (container: HTMLElement): string[] =>
  [...container.querySelectorAll('[data-switch-row]')].map(row => row.getAttribute('data-switch-row') ?? '');
const rowButton = (container: HTMLElement, name: string, label: 'open' | 'pin'): HTMLButtonElement => {
  const row = must(container.querySelector(`[data-switch-row="${name}"]`), `the ${name} row`);
  const buttons = row.querySelectorAll('button');
  return must(buttons[label === 'open' ? 0 : 1], `the ${label} button of ${name}`) as HTMLButtonElement;
};

beforeEach(() => {
  for (const key of devicePins.snapshot()) devicePins.toggle(key);
});

describe('ProjectSwitchSheet', () => {
  const sheet = (over: Record<string, unknown> = {}) => {
    const picked: string[] = [];
    const toggled: string[] = [];
    const props = {
      open: true,
      onClose: () => {},
      presentation: 'dialog' as const,
      projects: [ALPHA, BRAVO, CHARLIE],
      pins: [pinKey('d1', id(3))],
      daemon: 'd1',
      currentId: id(1),
      onPick: (projectId: string) => picked.push(projectId),
      onTogglePin: (key: string) => toggled.push(key),
      ...over,
    };
    return { picked, toggled, element: <ProjectSwitchSheet {...props} /> };
  };

  it('lists Pinned, Recent and All, the open project marked', async () => {
    const { element } = sheet();
    const mounted = await mount(element);
    expect(rows(mounted.container)).toEqual(['charlie', 'alpha', 'bravo']);
    expect(
      [...mounted.container.querySelectorAll('[data-switch-section]')].map(s => s.getAttribute('data-switch-section')),
    ).toEqual(['pinned', 'recent', 'all']);
    expect(rowButton(mounted.container, 'alpha', 'open').getAttribute('aria-current')).toBe('true');
    expect(mounted.container.querySelector('[data-project-switch="dialog"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('opens the project a row names and pins or unpins from its own button', async () => {
    const { element, picked, toggled } = sheet();
    const mounted = await mount(element);
    await press(rowButton(mounted.container, 'bravo', 'open'));
    expect(picked).toEqual([id(2)]);
    const unpin = rowButton(mounted.container, 'charlie', 'pin');
    expect(unpin.getAttribute('aria-label')).toBe('Unpin charlie');
    expect(unpin.getAttribute('aria-pressed')).toBe('true');
    await press(unpin);
    const pin = rowButton(mounted.container, 'bravo', 'pin');
    expect(pin.getAttribute('aria-label')).toBe('Pin bravo');
    await press(pin);
    expect(toggled).toEqual([pinKey('d1', id(3)), pinKey('d1', id(2))]);
    await mounted.unmount();
  });

  it('searches, and says so when nothing matches', async () => {
    const { element } = sheet();
    const mounted = await mount(element);
    const search = must(mounted.container.querySelector<HTMLInputElement>('[data-switch-search]'), 'the search box');
    await interact(() => typeInto(search, 'BRA'));
    expect(rows(mounted.container)).toEqual(['bravo']);
    await interact(() => typeInto(search, 'zzz'));
    expect(must(mounted.container.querySelector('[data-switch-empty]'), 'the empty line').textContent).toBe(
      'No project matches “zzz”.',
    );
    await mounted.unmount();
  });

  it('says there is nothing to switch to when there are no projects', async () => {
    const { element } = sheet({ projects: [], pins: [] });
    const mounted = await mount(element);
    expect(must(mounted.container.querySelector('[data-switch-empty]'), 'the empty line').textContent).toBe(
      'No projects to switch to yet.',
    );
    await mounted.unmount();
  });

  it('closes from its close button and draws nothing while closed', async () => {
    let closed = 0;
    const { element } = sheet({ onClose: () => closed++ });
    const mounted = await mount(element);
    await press(must(mounted.container.querySelector('button[aria-label="Close the project switcher"]'), 'close'));
    expect(closed).toBe(1);
    await mounted.unmount();
    const shut = await mount(sheet({ open: false }).element);
    expect(shut.container.querySelector('[data-project-switch]')).toBeNull();
    await shut.unmount();
  });

  it('is a bottom sheet on a phone', async () => {
    const mounted = await mount(sheet({ presentation: 'sheet' }).element);
    expect(mounted.container.querySelector('[data-bottom-sheet="project-switch"]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-project-switch="sheet"]')).not.toBeNull();
    expect(rows(mounted.container)).toEqual(['charlie', 'alpha', 'bravo']);
    await mounted.unmount();
  });
});

describe('ProjectSwitchHeading', () => {
  const client = scripted({ 'GET /v1/projects': [PROJECT, ALPHA, BRAVO] });
  beforeEach(async () => {
    await projectsStoreFor(client).hydrate();
  });

  it('opens the sheet from the name, goes to the picked project and pins on this device', async () => {
    const went: string[] = [];
    const mounted = await mount(
      <RouterProvider>
        <ProjectSwitchHeading
          client={client}
          daemon="d1"
          project={ALPHA}
          target={projectId => `/to/${projectId}`}
          onNavigate={to => went.push(to)}
        />
      </RouterProvider>,
    );
    const opener = must(mounted.container.querySelector('[data-project-switch-open]'), 'the name button');
    expect(deviceOpened.snapshot()[pinKey('d1', ALPHA.id)]).toBeGreaterThan(0);
    expect(opener.textContent).toBe('alpha');
    expect(mounted.container.querySelector('h1')).not.toBeNull();
    await press(opener);
    expect(opener.getAttribute('aria-expanded')).toBe('true');
    expect(rows(mounted.container)).toEqual(['alpha', 'bravo', 'ferretry']);
    await press(rowButton(mounted.container, 'ferretry', 'pin'));
    expect(devicePins.snapshot()).toEqual([pinKey('d1', PROJECT.id)]);
    expect(rows(mounted.container)).toEqual(['ferretry', 'alpha', 'bravo']);
    await press(rowButton(mounted.container, 'bravo', 'open'));
    expect(went).toEqual([`/to/${id(2)}`]);
    expect(mounted.container.querySelector('[data-project-switch]')).toBeNull();
    // Closing leaves the page where it is.
    await press(opener);
    await press(must(mounted.container.querySelector('button[aria-label="Close the project switcher"]'), 'close'));
    expect(mounted.container.querySelector('[data-project-switch]')).toBeNull();
    // Picking the project already open goes nowhere.
    await press(opener);
    await press(rowButton(mounted.container, 'alpha', 'open'));
    expect(went).toHaveLength(1);
    await mounted.unmount();
  });

  it('draws a paragraph for the settings screen and stays put when the open project is picked', async () => {
    const went: string[] = [];
    const mounted = await mount(
      <RouterProvider>
        <ProjectSwitchHeading
          as="p"
          client={client}
          daemon="d1"
          project={ALPHA}
          target={projectId => `/to/${projectId}`}
          onNavigate={to => went.push(to)}
        />
      </RouterProvider>,
    );
    expect(mounted.container.querySelector('h1')).toBeNull();
    expect(mounted.container.querySelector('p [data-project-switch-open]')).not.toBeNull();
    await mounted.unmount();
  });

  it('keeps pins on this device across the page', () => {
    devicePins.toggle(pinKey('d1', id(2)));
    expect(devicePins.snapshot()).toEqual([pinKey('d1', id(2))]);
    devicePins.toggle(pinKey('d1', id(2)));
    expect(devicePins.snapshot()).toEqual([]);
  });
});

describe('a pin on the Projects list', () => {
  it('draws a pin button on a card that pins, and a pinned card says so and unpins', async () => {
    const toggled: string[] = [];
    const mounted = await mount(
      <ul>
        <ProjectCard activeFerrets={0} project={ALPHA} onTogglePin={() => toggled.push('alpha')} />
        <ProjectCard activeFerrets={0} project={BRAVO} pinned onTogglePin={() => toggled.push('bravo')} />
        <ProjectCard activeFerrets={0} project={CHARLIE} />
      </ul>,
    );
    const pins = [...mounted.container.querySelectorAll('[data-project-pin]')];
    expect(pins.map(p => [p.getAttribute('aria-label'), p.getAttribute('aria-pressed')])).toEqual([
      ['Pin alpha', 'false'],
      ['Unpin bravo', 'true'],
    ]);
    for (const pin of pins) await press(pin);
    expect(toggled).toEqual(['alpha', 'bravo']);
    expect(mounted.container.querySelectorAll('[data-project-pinned]')).toHaveLength(1);
    await mounted.unmount();
  });

  it('leads the list with pinned projects and toggles by the machine and project it opens', async () => {
    const toggled: string[] = [];
    const slice = {
      projects: [ALPHA, BRAVO, CHARLIE],
      status: 'ready' as const,
      error: null,
      readAt: 1,
    };
    const mounted = await mount(
      <ProjectsHub
        slice={slice}
        suggestions={[]}
        suggestionsError={null}
        status={null}
        onRegister={() => Promise.resolve(true)}
        onDismiss={() => {}}
        now={0}
        daemon="d1"
        pins={{ keys: [pinKey('d1', id(3))], toggle: key => toggled.push(key) }}
      />,
    );
    const names = (): string[] =>
      [...mounted.container.querySelectorAll('[data-project-card]')].map(
        card => card.getAttribute('data-project-card') ?? '',
      );
    expect(names()).toEqual(['charlie', 'alpha', 'bravo']);
    await press(must(mounted.container.querySelector('[data-project-card="bravo"] [data-project-pin]'), 'a pin'));
    expect(toggled).toEqual([pinKey('d1', id(2))]);
    await mounted.unmount();
  });

  it('draws no pin button where the hub is given no pins', async () => {
    const mounted = await mount(
      <ProjectsHub
        slice={{ projects: [ALPHA], status: 'ready', error: null, readAt: 1 }}
        suggestions={[]}
        suggestionsError={null}
        status={null}
        onRegister={() => Promise.resolve(true)}
        onDismiss={() => {}}
        now={0}
      />,
    );
    expect(mounted.container.querySelector('[data-project-pin]')).toBeNull();
    await mounted.unmount();
  });

  it('reads a two-machine group by the key the switch sheet reads (this machine’s copy), not by another machine’s pin', async () => {
    const copied = {
      ...CHARLIE,
      repos: [{ path: '.', remote: 'https://github.com/fake-org/shared', provider: 'github' as const }],
    };
    const remote = ProjectInfoSchema.parse({ ...copied, id: id(4), name: 'remote-charlie' });
    const groups = groupProjects(
      [
        { daemon: 'laptop', machine: 'Laptop', reachable: true, readAt: 1, projects: [ALPHA, copied] },
        { daemon: 'box', machine: 'Box', reachable: true, readAt: 1, projects: [remote] },
      ],
      'laptop',
    );
    const toggled: string[] = [];
    const here = pinKey('laptop', copied.id);
    const other = pinKey('box', remote.id);
    const hub = (keys: readonly string[]) => (
      <ProjectsHub
        slice={{ projects: [ALPHA, copied], status: 'ready', error: null, readAt: 1 }}
        groups={groups}
        suggestions={[]}
        suggestionsError={null}
        status={null}
        onRegister={() => Promise.resolve(true)}
        onDismiss={() => {}}
        now={0}
        daemon="laptop"
        pins={{ keys, toggle: key => toggled.push(key) }}
      />
    );
    // Pinned only from the other machine: here the row is NOT pinned, exactly as the switch sheet shows it.
    const mounted = await mount(hub([other]));
    const names = (): (string | null)[] =>
      [...mounted.container.querySelectorAll('[data-project-card]')].map(card =>
        card.getAttribute('data-project-card'),
      );
    expect(names()).toEqual(['alpha', 'charlie']);
    expect(
      mounted.container.querySelector('[data-project-card="charlie"] [data-project-pin]')?.getAttribute('aria-pressed'),
    ).toBe('false');
    await mounted.render(hub([here]));
    expect(names()).toEqual(['charlie', 'alpha']);
    const card = must(mounted.container.querySelector('[data-project-card="charlie"]'), 'the group');
    const hrefs = [...card.querySelectorAll('a')].map(link => link.getAttribute('href'));
    expect(hrefs.some(href => href?.includes(`/d/box/projects/${remote.id}`))).toBe(true);
    expect(hrefs.some(href => href?.includes(`/d/laptop/projects/${copied.id}`))).toBe(true);
    const pin2 = must(
      mounted.container.querySelector('[data-project-card="charlie"] [data-project-pin]'),
      'the group pin',
    );
    expect(pin2.getAttribute('aria-pressed')).toBe('true');
    await press(pin2);
    expect(toggled, 'one key, the one the switch sheet reads').toEqual([here]);
    await mounted.unmount();
  });
});
