/**
 * Info as two tabs of the side panel (Setup › Info and Setup › Runtime) and one row of the header menu: each tab reads
 * through the client by route key and draws a refusal or an unreadable body as words rather than a claim about the ferret;
 * the menu row brings the tab on screen through the workspace.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ComponentType } from 'react';
import { createInfoOverviewPanel, createInfoPanel, createInfoRuntimePanel } from '../../../../app/views/info.tsx';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { type Call, scripted } from '../support/client.ts';
import { ferretOf } from './fixtures.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 12; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const ANSWERS = {
  'GET /v1/ferrets/:ferretId': ferretOf('f1', {
    name: 'hadi',
    title: 'Fix the login bug',
    model: 'opus',
    runtime: 'nero',
  }),
  'GET /v1/ferrets': [ferretOf('f1'), ferretOf('c1', { name: 'sol', parent: 'f1' })],
  'GET /v1/worktrees': { worktrees: [] },
  'GET /v1/ferrets/:ferretId/relaunch-settings': { current: false, reasons: ['settings'] },
  'POST /v1/ferrets/:ferretId/move': ferretOf('f1', { name: 'hadi', runtime: 'nero' }),
};

const open = async (
  routes: Record<string, unknown> = ANSWERS,
  calls: Call[] = [],
  which: 'overview' | 'runtime' = 'overview',
) => {
  const create = which === 'overview' ? createInfoOverviewPanel : createInfoRuntimePanel;
  const Panel = create(scripted(routes, calls)) as ComponentType<PanelProps>;
  mounted = await mount(<Panel {...({ subject: 'f1' } satisfies PanelProps)} />);
  await settle();
  return { root: mounted.container, calls };
};

describe('the info tabs', () => {
  it('draw nothing without a ferret, and read nothing', async () => {
    for (const create of [createInfoOverviewPanel, createInfoRuntimePanel]) {
      const calls: Call[] = [];
      const Panel = create(scripted(ANSWERS, calls)) as ComponentType<PanelProps>;
      mounted = await mount(<Panel />);
      expect(mounted.container.textContent).toBe('');
      expect(calls).toEqual([]);
      await mounted.unmount();
    }
    mounted = undefined;
  });

  it('the menu row draws nothing where the layout places no Info tab (outside a shell, none); the browser test clicks it', async () => {
    const Row = createInfoPanel(scripted(ANSWERS, [])) as ComponentType<PanelProps>;
    mounted = await mount(<Row {...({ subject: 'f1' } satisfies PanelProps)} />);
    expect(mounted.container.querySelector('[data-info-toggle]')).toBeNull();
    expect(mounted.container.querySelector('[data-info-panel]'), 'and it is never an overlay').toBeNull();
  });

  it('Info reads the ferret, its sub-ferrets and the worktree by route key, and not the relaunch dial', async () => {
    const { root, calls } = await open();
    expect(root.querySelector('[data-info-row="Name"]')?.textContent).toContain('Hadi');
    expect(root.querySelector('[data-info-row="Task"] dd')?.textContent).toBe('Fix the login bug');
    expect(root.querySelector('[data-info-row="Worktree"] dd')?.textContent).toBe('Main checkout');
    expect(root.querySelectorAll('[data-sub-ferret]').length).toBe(1);
    expect(calls.map(call => call.route).sort()).toEqual([
      'GET /v1/ferrets',
      'GET /v1/ferrets/:ferretId',
      'GET /v1/worktrees',
    ]);
  });

  it('Runtime reads the relaunch dial, and restarts through the same move as Actions', async () => {
    const { root, calls } = await open(ANSWERS, [], 'runtime');
    expect(calls.some(call => call.route.endsWith('relaunch-settings'))).toBe(true);
    expect(calls.some(call => call.route === 'GET /v1/worktrees')).toBe(false);
    expect(root.querySelector('[data-info-row="Model"] dd')?.textContent).toBe('opus');
    expect(root.querySelector('[data-info-settings="stale"]')).not.toBeNull();

    await interact(() => must(root.querySelector<HTMLButtonElement>('[data-info-restart]'), 'restart').click());
    await settle();
    expect(calls.find(call => call.route === 'POST /v1/ferrets/:ferretId/move')?.body).toMatchObject({
      agent: 'nero',
      forceInflight: false,
    });
    expect(root.querySelector('[data-info-settings="restarted"]')).not.toBeNull();
  });

  it('never shows Restarted when the daemon paused the restart, and holds the pause with Restart anyway', async () => {
    const paused = Object.assign(new Error('There is no recorded conversation to resume.'), {
      status: 409,
      code: 'conversation_unresumable',
    });
    const { root, calls } = await open({ ...ANSWERS, 'POST /v1/ferrets/:ferretId/move': paused }, [], 'runtime');
    await interact(() => must(root.querySelector<HTMLButtonElement>('[data-info-restart]'), 'restart').click());
    await settle();
    expect(root.querySelector('[data-info-settings="restarted"]')).toBeNull();
    expect(root.textContent).not.toContain('Restarted');
    expect(root.querySelector('[data-restart-unresumable]')).not.toBeNull();
    expect(root.textContent).toContain('There is no recorded conversation to resume.');
    // The row is still offering the Restart: nothing was claimed as done.
    expect(root.querySelector('[data-info-settings="stale"]')).not.toBeNull();
    expect(calls.filter(call => call.route.endsWith('/move'))).toHaveLength(1);
  });

  it('says a failed restart in words and does not claim it', async () => {
    const down = new Error('the pane is gone');
    const { root } = await open({ ...ANSWERS, 'POST /v1/ferrets/:ferretId/move': down }, [], 'runtime');
    await interact(() => must(root.querySelector<HTMLButtonElement>('[data-info-restart]'), 'restart').click());
    await settle();
    expect(root.textContent).toContain('Couldn’t restart: the pane is gone');
    expect(root.querySelector('[data-info-settings="restarted"]')).toBeNull();
  });

  it('reads an ended ferret’s last words through the stored last screen route, never from its record', async () => {
    const calls: Call[] = [];
    const { root } = await open(
      {
        ...ANSWERS,
        'GET /v1/ferrets/:ferretId': ferretOf('f1', { state: 'stopped', cause: { kind: 'signal', signal: 9 } }),
        'GET /v1/ferrets/:ferretId/last-screen': { screen: '$ build\n\nout of memory\nKilled\n' },
      },
      calls,
    );
    expect(calls.some(call => call.route === 'GET /v1/ferrets/:ferretId/last-screen')).toBe(true);
    expect(root.querySelector('[data-info-last-lines]')?.textContent).toBe('$ build\nout of memory\nKilled');
  });

  it('reads no last screen for a ferret that is going or whose end somebody chose, and draws none a refusal hid', async () => {
    const going = await open();
    expect(going.calls.some(call => call.route.endsWith('/last-screen'))).toBe(false);
    await mounted?.unmount();
    const refused = await open({
      ...ANSWERS,
      'GET /v1/ferrets/:ferretId': ferretOf('f1', { state: 'stopped', cause: { kind: 'agent_crashed', exitCode: 1 } }),
      'GET /v1/ferrets/:ferretId/last-screen': Object.assign(new Error('forbidden'), { status: 403 }),
    });
    expect(refused.root.querySelector('[data-info-last-lines]')).toBeNull();
    expect(refused.root.querySelector('[data-info-cause]')?.textContent).toContain('exited with code 1');
  });

  it('says a refused read in the daemon’s words and draws no ferret', async () => {
    const refusal = Object.assign(new Error('no ferret f1'), { status: 404 });
    const { root } = await open({ ...ANSWERS, 'GET /v1/ferrets/:ferretId': refusal });
    expect(root.textContent).toContain('Couldn’t read this ferret: no ferret f1');
    expect(root.querySelector('[data-info-row]')).toBeNull();
  });

  it('keeps Overview drawn when only the worktree list cannot be read', async () => {
    const { root } = await open({ ...ANSWERS, 'GET /v1/worktrees': new Error('git is unavailable') });
    expect(root.querySelector('[data-info-row="Worktree"] dd')?.textContent).toBe('Unknown');
    expect(root.querySelector('[data-info-row="Folder"]')).not.toBeNull();
  });
});
