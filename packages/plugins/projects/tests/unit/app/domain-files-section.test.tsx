import { describe, expect, it } from 'bun:test';
import { interact, must, mount, RouterProvider, settleUntil, ShellContext } from '@ferretry/app/testing';
import { ProjectSettings } from '../../../app/features/project-setup/settings-screen.tsx';
import {
  BoardFilePanel,
  LoopsFilePanel,
  PullsFilePanel,
} from '../../../app/features/project-setup/domain-files/domain-files-section.tsx';
import { type Call, clickEvent, PROJECT, refusal, scripted, SWITCH_OFF } from './support/client.ts';

const FILE = 'GET /v1/config/file';
const WATCH = 'GET /v1/pulls/watch';
const SWITCH = 'GET /v1/board/projects/:projectId/switch';
const ID = PROJECT.id;

const watchRow = { project: ID, watch: true, watchedBy: 'you', notify: { ciFailed: true } };

describe('LoopsFilePanel', () => {
  it('names the file, says what it sets and offers no editor of its own', async () => {
    const calls: Call[] = [];
    const client = scripted(
      { [FILE]: { path: `loop-projects/${ID}.yaml`, exists: true, text: 'run:\n  minutes: 5\n', etag: 'e' } },
      calls,
    );
    const mounted = await mount(<LoopsFilePanel client={client} projectId={ID} />);
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-domain-summary="loops"]') !== null, 'loops line', interact);
    expect(c.textContent).toContain(`config/loop-projects/${ID}.yaml`);
    expect(c.querySelector('[data-domain-summary="loops"]')?.textContent).toBe('Sets run.');
    expect(c.querySelector('[data-domain-editor="file"]')?.textContent).toContain('no screen');
    expect(calls[0]?.query?.path).toBe(`loop-projects/${ID}.yaml`);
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
    await settleUntil(() => c.querySelector('[data-domain-summary="pulls"]') !== null, 'pulls line', interact);
    expect(c.querySelector('[data-domain-summary="pulls"]')?.textContent).toBe(
      'Watching. Alerts: CI failed. You chose this.',
    );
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
    await settleUntil(
      () => mounted.container.querySelector('[data-domain-summary="pulls"]') !== null,
      'line',
      interact,
    );
    expect(mounted.container.textContent).toContain('Not watched');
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
});

describe('the Settings screen', () => {
  const screen = (offered: readonly string[]) => {
    const all = ['loops', 'pulls', 'board'].map(id => ({ id }));
    const runtime = {
      surfaces: all,
      listedSurfaces: () => all.filter(entry => offered.includes(entry.id)),
      subscribe: () => () => undefined,
      version: () => 0,
      appHook: () => undefined,
    };
    const client = scripted({
      'GET /v1/projects': [PROJECT],
      [FILE]: { path: 'x', exists: false, text: '', etag: 'absent' },
      [WATCH]: { projects: [watchRow] },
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

  it('draws one panel per offered domain and says which have no file', async () => {
    const mounted = await mount(screen(['loops', 'pulls', 'board']));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-domain-panel="loops"]') !== null, 'panels', interact);
    expect(panels(c)).toEqual(expect.arrayContaining(['loops', 'pulls', 'board']));
    expect(c.querySelector('[data-domain-files-gap]')?.textContent).toContain('Warden');
    await mounted.unmount();
  });

  it('hides a domain this daemon does not offer', async () => {
    const mounted = await mount(screen(['pulls']));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-domain-panel="pulls"]') !== null, 'pulls panel', interact);
    expect(panels(c)).toContain('pulls');
    expect(panels(c)).not.toContain('loops');
    expect(panels(c)).not.toContain('board');
    expect(c.querySelector('[data-domain-panel="loops"]')).toBeNull();
    await mounted.unmount();
  });
});
