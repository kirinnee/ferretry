import { describe, expect, it } from 'bun:test';
import type { Authority, ViewPlace } from '@ferretry/app';
import { interact, must, mount, RouterProvider, settleUntil, ShellContext, WithViewPlace } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { ProjectSettings } from '../../../app/features/project-setup/settings-screen.tsx';
import {
  BoardFilePanel,
  LoopsFilePanel,
  PullsFilePanel,
  ToolsFilePanel,
} from '../../../app/features/project-setup/domain-files/domain-files-section.tsx';
import { type Call, clickEvent, PROJECT, refusal, scripted, SWITCH_OFF } from './support/client.ts';

const FILE = 'GET /v1/config/file';
const WATCH = 'GET /v1/pulls/watch';
const SWITCH = 'GET /v1/board/projects/:projectId/switch';
const TOOLS = 'GET /v1/tools';
const ID = PROJECT.id;
const OTHER = '99999999-9999-4999-8999-999999999999';

const watchRow = { project: ID, watch: true, watchedBy: 'you', notify: { ciFailed: true } };
const file = (over: object = {}) => ({ path: `loop-projects/${ID}.yaml`, exists: true, text: '', etag: 'e', ...over });

/** A place where every route answers `authority`, except the ones named in `except`. */
const place = (authority: Authority, except: Readonly<Record<string, Authority>> = {}): ViewPlace => ({
  daemon: 'd',
  machine: 'workstation',
  online: true,
  authority: () => authority,
  authorityOf: route => except[route] ?? authority,
  press: act => act(),
});
const inPlace = (view: ViewPlace, children: ReactNode) => <WithViewPlace place={view}>{children}</WithViewPlace>;
const NOT_GRANTED: Authority = { kind: 'refused', refusal: 'not-granted' };

const lineOf = (c: HTMLElement, domain: string) => c.querySelector(`[data-domain-summary="${domain}"]`);
const ready = (c: HTMLElement, domain: string) =>
  settleUntil(
    () => lineOf(c, domain) !== null || c.querySelector(`[data-domain-denied="${domain}"]`) !== null,
    domain,
    interact,
  );

describe('LoopsFilePanel', () => {
  it('names the file, says what it sets and offers no editor of its own', async () => {
    const calls: Call[] = [];
    const client = scripted({ [FILE]: file({ text: 'run:\n  minutes: 5\n' }) }, calls);
    const mounted = await mount(<LoopsFilePanel client={client} projectId={ID} />);
    const c = mounted.container;
    await ready(c, 'loops');
    expect(c.textContent).toContain(`config/loop-projects/${ID}.yaml`);
    expect(lineOf(c, 'loops')?.textContent).toBe('Sets run.');
    expect(c.querySelector('[data-domain-editor="file"]')?.textContent).toContain('no screen');
    expect(calls[0]?.query?.path).toBe(`loop-projects/${ID}.yaml`);
    await mounted.unmount();
  });

  it('says "No file yet" only when there is no file, and "Sets nothing yet" for one that sets nothing', async () => {
    const absent = await mount(
      <LoopsFilePanel client={scripted({ [FILE]: file({ exists: false }) })} projectId={ID} />,
    );
    await ready(absent.container, 'loops');
    expect(lineOf(absent.container, 'loops')?.textContent).toBe('No file yet. The defaults apply.');
    await absent.unmount();
    const empty = await mount(
      <LoopsFilePanel client={scripted({ [FILE]: file({ text: '# nothing\n' }) })} projectId={ID} />,
    );
    await ready(empty.container, 'loops');
    expect(lineOf(empty.container, 'loops')?.textContent).toBe('Sets nothing yet. The defaults apply.');
    await empty.unmount();
  });

  it('says a broken file is broken with the daemon’s first problem, and does not print what it sets', async () => {
    const client = scripted({
      [FILE]: file({
        text: 'run:\n  minutes: nope\n',
        state: 'invalid',
        issues: [{ path: 'x', severity: 'error', message: 'run.minutes must be a number', fix: 'fix it' }],
      }),
    });
    const mounted = await mount(<LoopsFilePanel client={client} projectId={ID} />);
    await ready(mounted.container, 'loops');
    const line = must(lineOf(mounted.container, 'loops'), 'line');
    expect(line.textContent).toContain('run.minutes must be a number');
    expect(line.textContent).toContain('last good version stays in effect');
    expect(line.textContent).not.toContain('Sets run');
    expect(line.getAttribute('data-domain-tone')).toBe('attention');
    await mounted.unmount();
  });

  it('says a held change waits for the owner’s yes, and a withheld text is withheld', async () => {
    const waiting = await mount(
      <LoopsFilePanel
        client={scripted({ [FILE]: file({ text: 'run:\n  minutes: 1\n', state: 'pending' }) })}
        projectId={ID}
      />,
    );
    await ready(waiting.container, 'loops');
    expect(lineOf(waiting.container, 'loops')?.textContent).toContain('waiting for your yes');
    await waiting.unmount();
    const withheld = await mount(
      <LoopsFilePanel
        client={scripted({
          [FILE]: file({
            exists: true,
            text: '# hidden\n',
            issues: [
              { severity: 'error', message: 'the text of this file is not shown because it holds a raw secret' },
            ],
          }),
        })}
        projectId={ID}
      />,
    );
    await ready(withheld.container, 'loops');
    expect(lineOf(withheld.container, 'loops')?.textContent).toContain('This device cannot see what is in it');
    expect(withheld.container.textContent).not.toContain('No file yet');
    await withheld.unmount();
  });

  it.each([
    ['invalid', 'run.minutes must be a number'],
    ['pending', 'waiting for your yes'],
  ])('a %s file whose text is withheld says both, and what stays in effect', async (state, said) => {
    const answer = file({
      text: '# hidden\n',
      state,
      issues: [
        { severity: 'error', message: 'the text of this file is not shown because it holds a raw secret' },
        ...(state === 'invalid' ? [{ severity: 'error', message: 'run.minutes must be a number' }] : []),
      ],
    });
    const mounted = await mount(<LoopsFilePanel client={scripted({ [FILE]: answer })} projectId={ID} />);
    await ready(mounted.container, 'loops');
    const line = lineOf(mounted.container, 'loops')?.textContent;
    expect(line).toContain(said);
    expect(line).toContain('stays in effect');
    expect(line).toContain('This device cannot see what is in it');
    await mounted.unmount();
  });

  it('says the daemon’s sentence when the read fails', async () => {
    const client = scripted({ [FILE]: refusal(500, 'the store is unreadable') });
    const mounted = await mount(<LoopsFilePanel client={client} projectId={ID} />);
    await settleUntil(
      () => mounted.container.querySelector('[data-domain-failed="loops"]') !== null,
      'failed',
      interact,
    );
    expect(mounted.container.textContent).toContain('the store is unreadable');
    await mounted.unmount();
  });

  it('says a read the daemon denies in a plain sentence, not as a failure', async () => {
    const client = scripted({ [FILE]: refusal(403, 'not granted', 'not_granted') });
    const mounted = await mount(<LoopsFilePanel client={client} projectId={ID} />);
    await ready(mounted.container, 'loops');
    expect(mounted.container.querySelector('[data-domain-denied="loops"]')?.textContent).toBe(
      'This device may not read this file.',
    );
    expect(mounted.container.querySelector('[data-domain-failed]')).toBeNull();
    await mounted.unmount();
  });

  it('keeps the last good reading when a later read fails, with a short "Couldn’t refresh" line', async () => {
    let up = true;
    const client = scripted({
      [FILE]: () => (up ? file({ text: 'run:\n  minutes: 5\n' }) : refusal(503, 'the daemon is unreachable')),
    });
    const first = await mount(<LoopsFilePanel client={client} projectId={ID} />);
    await ready(first.container, 'loops');
    await first.unmount(); // a folded phone panel unmounts its body
    up = false;
    const second = await mount(<LoopsFilePanel client={client} projectId={ID} />);
    const c = second.container;
    await settleUntil(() => c.querySelector('[data-domain-stale="loops"]') !== null, 'stale', interact);
    expect(lineOf(c, 'loops')?.textContent).toBe('Sets run.');
    expect(c.querySelector('[data-domain-stale="loops"]')?.textContent).toContain('the daemon is unreachable');
    expect(c.querySelector('[data-domain-failed]')).toBeNull();
    await second.unmount();
  });

  it('an older read that answers last never replaces the newer reading', async () => {
    const slow = Promise.withResolvers<object>();
    const answers: (() => unknown)[] = [
      () => slow.promise,
      () => file({ text: 'review:\n  rounds: 2\n' }),
      () => refusal(503, 'down'),
    ];
    const client = scripted({ [FILE]: () => answers.shift()?.() });
    const first = await mount(<LoopsFilePanel client={client} projectId={ID} />);
    await first.unmount(); // folded while the first read is still on its way
    const second = await mount(<LoopsFilePanel client={client} projectId={ID} />);
    await ready(second.container, 'loops');
    await second.unmount();
    await interact(() => slow.resolve(file({ text: 'run:\n  minutes: 5\n' })));
    const third = await mount(<LoopsFilePanel client={client} projectId={ID} />);
    const c = third.container;
    await settleUntil(() => c.querySelector('[data-domain-stale="loops"]') !== null, 'stale', interact);
    expect(lineOf(c, 'loops')?.textContent).toBe('Sets review.');
    await third.unmount();
  });

  it('never shows a reading for another project or another machine', async () => {
    let up = true;
    const route = () => (up ? file({ text: 'run:\n  minutes: 5\n' }) : refusal(503, 'down'));
    const client = scripted({ [FILE]: route });
    const first = await mount(<LoopsFilePanel client={client} projectId={ID} />);
    await ready(first.container, 'loops');
    await first.unmount();
    up = false;
    const otherProject = await mount(<LoopsFilePanel client={client} projectId={OTHER} />);
    await settleUntil(
      () => otherProject.container.querySelector('[data-domain-failed="loops"]') !== null,
      'failed',
      interact,
    );
    expect(lineOf(otherProject.container, 'loops')).toBeNull();
    await otherProject.unmount();
    const otherMachine = await mount(<LoopsFilePanel client={scripted({ [FILE]: route })} projectId={ID} />);
    await settleUntil(
      () => otherMachine.container.querySelector('[data-domain-failed="loops"]') !== null,
      'failed',
      interact,
    );
    expect(lineOf(otherMachine.container, 'loops')).toBeNull();
    await otherMachine.unmount();
  });
});

describe('ToolsFilePanel', () => {
  it('reads Tools’ own project-filtered answer, names what is installed and never shows a slot’s pointer', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [TOOLS]: {
          packages: [],
          installs: [
            {
              project: { id: ID, name: 'ferretry' },
              tool: 'aws',
              install: 'work',
              label: 'aws · work',
              secrets: [{ slot: 'AWS_KEY', reference: { name: 'MY_AWS_SECRET_POINTER' }, required: true }],
            },
          ],
        },
      },
      calls,
    );
    const mounted = await mount(<ToolsFilePanel client={client} projectId={ID} />);
    const c = mounted.container;
    await ready(c, 'tools');
    expect(lineOf(c, 'tools')?.textContent).toBe('Installed: aws · work.');
    expect(c.textContent).toContain(`config/tool-installs/${ID}.yaml`);
    expect(c.querySelector('[data-domain-editor="file"]')?.textContent).toContain('no screen');
    expect(c.textContent).not.toContain('MY_AWS_SECRET_POINTER');
    expect(calls[0]).toMatchObject({ route: TOOLS, query: { project: ID } });
    await mounted.unmount();
  });

  it('says when nothing is installed', async () => {
    const mounted = await mount(
      <ToolsFilePanel client={scripted({ [TOOLS]: { packages: [], installs: [] } })} projectId={ID} />,
    );
    await ready(mounted.container, 'tools');
    expect(lineOf(mounted.container, 'tools')?.textContent).toBe('Nothing installed for this project yet.');
    await mounted.unmount();
  });
});

describe('PullsFilePanel', () => {
  it('shows the watch line and goes to the PRs screen to change it, writing nothing', async () => {
    const calls: Call[] = [];
    const went: string[] = [];
    const client = scripted({ [WATCH]: { projects: [watchRow] } }, calls);
    const mounted = await mount(
      <PullsFilePanel client={client} daemon="workstation" projectId={ID} onNavigate={to => went.push(to)} />,
    );
    const c = mounted.container;
    await ready(c, 'pulls');
    expect(lineOf(c, 'pulls')?.textContent).toBe('Watching. Alerts: CI failed. You chose this.');
    await interact(() => must(c.querySelector('[data-domain-editor="screen"]'), 'button').dispatchEvent(clickEvent()));
    expect(went).toEqual(['/d/workstation/pulls']);
    expect(calls.every(call => call.route === WATCH)).toBe(true);
    await mounted.unmount();
  });

  it('reads a project the watcher does not list as not watched', async () => {
    const client = scripted({ [WATCH]: { projects: [] } });
    const mounted = await mount(
      <PullsFilePanel client={client} daemon="d" projectId={ID} onNavigate={() => undefined} />,
    );
    await ready(mounted.container, 'pulls');
    expect(mounted.container.textContent).toContain('Not watched');
    await mounted.unmount();
  });

  it('offers no change link to a device that may not change it, and says so', async () => {
    const client = scripted({ [WATCH]: { projects: [watchRow] } });
    const mounted = await mount(
      inPlace(
        place({ kind: 'open' }, { 'PATCH /v1/pulls/watch/:project': NOT_GRANTED }),
        <PullsFilePanel client={client} daemon="d" projectId={ID} onNavigate={() => undefined} />,
      ),
    );
    await ready(mounted.container, 'pulls');
    expect(mounted.container.querySelector('[data-domain-editor="screen"]')).toBeNull();
    expect(mounted.container.querySelector('[data-domain-read-only="pulls"]')?.textContent).toBe(
      'This device can look at this but not change it.',
    );
    await mounted.unmount();
  });

  it('offers no change link after a denied read', async () => {
    const client = scripted({ [WATCH]: refusal(403, 'not granted') });
    const mounted = await mount(
      <PullsFilePanel client={client} daemon="d" projectId={ID} onNavigate={() => undefined} />,
    );
    await ready(mounted.container, 'pulls');
    expect(mounted.container.querySelector('[data-domain-denied="pulls"]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-domain-editor="screen"]')).toBeNull();
    await mounted.unmount();
  });
});

describe('BoardFilePanel', () => {
  it('embeds Board’s own switch under the file name', async () => {
    const client = scripted({ [SWITCH]: SWITCH_OFF });
    const mounted = await mount(<BoardFilePanel client={client} projectId={ID} />);
    await settleUntil(
      () => mounted.container.querySelector('[data-project-board-switch="off"]') !== null,
      'switch',
      interact,
    );
    expect(mounted.container.textContent).toContain(`state/board/boards/${ID}.json`);
    expect(must(mounted.container.querySelector('[data-domain-editor="embedded"]'), 'slot')).toBeTruthy();
    await mounted.unmount();
  });

  it('draws the switch as a reading, with no enabled control, for a device that may not set it', async () => {
    const client = scripted({ [SWITCH]: { ...SWITCH_OFF, on: true, setBy: 'owner' } });
    const mounted = await mount(
      inPlace(
        place({ kind: 'open' }, { 'PUT /v1/board/projects/:projectId/switch': NOT_GRANTED }),
        <BoardFilePanel client={client} projectId={ID} />,
      ),
    );
    const c = mounted.container;
    await ready(c, 'board');
    expect(lineOf(c, 'board')?.textContent).toBe('Ferrets here keep a task for their work. You set this.');
    expect(c.querySelector('[role="switch"]')).toBeNull();
    expect(c.querySelector('[data-project-board-switch]')).toBeNull();
    expect(c.querySelector('[data-domain-read-only="board"]')?.textContent).toContain(
      'This device can look at this but not change it.',
    );
    await mounted.unmount();
  });
});

describe('the Settings screen', () => {
  type Stand = 'allowed' | 'unread' | 'missing' | 'off';
  const screen = (stands: Readonly<Record<string, Stand>>) => {
    // `loops` alone would offer nothing: it is the watches.
    const all = ['loops', 'rounds', 'tools', 'pulls', 'board'].map(id => ({ id }));
    const runtime = {
      surfaces: all,
      listedSurfaces: () => all.filter(entry => stands[entry.id] !== 'off'),
      standing: (_daemon: string, id: string) =>
        stands[id] === 'missing'
          ? { state: 'blocked', reason: 'missing' }
          : stands[id] === 'unread'
            ? { state: 'blocked', reason: 'unread' }
            : { state: 'allowed' },
      subscribe: () => () => undefined,
      version: () => 0,
      appHook: () => undefined,
    };
    const client = scripted({
      'GET /v1/projects': [PROJECT],
      [FILE]: { path: 'x', exists: false, text: '', etag: 'absent' },
      [WATCH]: { projects: [watchRow] },
      [TOOLS]: { packages: [], installs: [] },
      [SWITCH]: SWITCH_OFF,
      'GET /v1/runtimes': { format: 'present', runtimes: [] },
      'GET /v1/runtimes/machine': { defaultRuntime: '' },
      'GET /v1/worktrees': { worktrees: [], managedRoot: '/w' },
    });
    return (
      <ShellContext.Provider value={{ runtime } as never}>
        <RouterProvider>
          <ProjectSettings client={client} daemon="d" project={PROJECT} onNavigate={() => undefined} />
        </RouterProvider>
      </ShellContext.Provider>
    );
  };
  const panels = (c: HTMLElement) =>
    [...c.querySelectorAll('[data-settings-section]')].map(node => node.getAttribute('data-settings-section'));
  const all: Readonly<Record<string, Stand>> = {
    rounds: 'allowed',
    tools: 'allowed',
    pulls: 'allowed',
    board: 'allowed',
  };

  it('draws one panel per offered domain, Tools included, and says which have no file and where MCP keeps its switches', async () => {
    const mounted = await mount(screen(all));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-domain-panel="loops"]') !== null, 'panels', interact);
    expect(panels(c)).toEqual(expect.arrayContaining(['loops', 'tools', 'pulls', 'board']));
    const gap = c.querySelector('[data-domain-files-gap]')?.textContent ?? '';
    expect(gap).toContain('Warden');
    expect(gap).not.toContain('Tools,');
    expect(gap).toContain('shared catalog');
    await mounted.unmount();
  });

  it('reads the Loops panel again when copied settings were applied, without a remount', async () => {
    const LOOPS_PATH = `loop-projects/${ID}.yaml`;
    const HELD = 'GET /v1/projects/:id/settings-proposal';
    const PUT = 'PUT /v1/config/file';
    let loops = '';
    const proposal = {
      from: 'laptop',
      receivedAt: '2026-12-18T10:00:00.000Z',
      revision: '11111111-1111-4111-8111-111111111111',
      files: [{ collection: 'loop-projects', text: 'review:\n  rounds: 2\n' }],
    };
    const runtime = {
      surfaces: ['rounds'].map(id => ({ id })),
      listedSurfaces: () => [{ id: 'rounds' }],
      standing: () => ({ state: 'allowed' }),
      subscribe: () => () => undefined,
      version: () => 0,
      appHook: () => undefined,
    };
    const client = scripted({
      'GET /v1/projects': [PROJECT],
      [FILE]: (call: Call) =>
        call.query?.path === LOOPS_PATH
          ? { path: LOOPS_PATH, exists: loops !== '', text: loops, etag: loops === '' ? 'absent' : 'e2' }
          : { path: 'x', exists: false, text: '', etag: 'absent' },
      [PUT]: (call: Call) => {
        loops = (call.body as { text: string }).text;
        return { outcome: 'applied' };
      },
      [HELD]: { proposal },
      'DELETE /v1/projects/:id/settings-proposal': { proposal: null },
      [WATCH]: { projects: [watchRow] },
      [TOOLS]: { packages: [], installs: [] },
      [SWITCH]: SWITCH_OFF,
      'GET /v1/runtimes': { format: 'present', runtimes: [] },
      'GET /v1/runtimes/machine': { defaultRuntime: '' },
      'GET /v1/worktrees': { worktrees: [], managedRoot: '/w' },
    });
    const mounted = await mount(
      <ShellContext.Provider value={{ runtime } as never}>
        <RouterProvider>
          <ProjectSettings client={client} daemon="d" project={PROJECT} onNavigate={() => undefined} />
        </RouterProvider>
      </ShellContext.Provider>,
    );
    const c = mounted.container;
    await settleUntil(() => lineOf(c, 'loops') !== null, 'the Loops reading', interact);
    expect(lineOf(c, 'loops')?.textContent).toBe('No file yet. The defaults apply.');
    await settleUntil(() => c.querySelector('[data-settings-proposal-apply]') !== null, 'the proposal', interact);
    await interact(() => c.querySelector('[data-settings-proposal-apply]')?.dispatchEvent(clickEvent()));
    await settleUntil(
      () => lineOf(c, 'loops')?.textContent === 'Sets review.',
      'the Loops reading to follow the write',
      interact,
    );
    await mounted.unmount();
  });

  it('hides a domain this daemon turned off, and one its inventory does not hold at all', async () => {
    const mounted = await mount(screen({ ...all, rounds: 'off', tools: 'missing', board: 'missing' }));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-domain-panel="pulls"]') !== null, 'pulls panel', interact);
    expect(panels(c)).toContain('pulls');
    for (const gone of ['loops', 'tools', 'board']) {
      expect(panels(c)).not.toContain(gone);
      expect(c.querySelector(`[data-domain-panel="${gone}"]`)).toBeNull();
    }
    await mounted.unmount();
  });

  it('shows the panel in its loading state, not hidden, while the inventory is still unread', async () => {
    const mounted = await mount(screen({ ...all, tools: 'unread' }));
    await settleUntil(
      () => mounted.container.querySelector('[data-domain-panel="tools"]') !== null,
      'tools panel',
      interact,
    );
    expect(panels(mounted.container)).toContain('tools');
    await mounted.unmount();
  });
});
