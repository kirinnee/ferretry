/**
 * Onboarding's app half, parity with today's first-run surfaces (docs/design/rebuild-parity.tsv, owner `onboarding`,
 * kind S). One test per row group, its title naming every row it proves. Each surface is proved by drawing it over a
 * fake client or fake progress store: no daemon, no network, a `.invalid` origin for every link.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { routeTable } from '@ferretry/app';
import { noteClientDaemon } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import app from '../../../app/index.ts';
import { createSetupTab } from '../../../app/views/onboarding-views.tsx';
import manifest from '../../../manifest.ts';
import { interact, mount } from '../support/dom.ts';

const screens = (manifest.ui?.screens ?? []).map(screen => ({
  plugin: manifest.id,
  id: screen.id,
  path: screen.path,
  label: screen.id,
}));

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe('the feature, its routes and its settings entry', () => {
  it('S-0314 the feature is Onboarding’s own: its screens, settings tab and shell views are declared and built, the Home stepper and the two pages Onboarding draws in its own flow', () => {
    expect(manifest.kinds).toContain('view');
    // No daemon-less first-run page any more: Connect and Confirm are Access's `/pair` (onboarding O4).
    expect((manifest.ui?.screens ?? []).map(screen => screen.id).toSorted()).toEqual(['flow', 'setup', 'steps']);
    const half = app.build?.({ manifest: app.manifest, client: {} as PluginClient });
    expect(Object.keys(half?.screens ?? {}).toSorted()).toEqual(['flow', 'setup', 'steps']);
    expect(Object.keys(half?.settings ?? {})).toEqual(['setup', 'tools']);
    expect(Object.keys(half?.panels ?? {})).toEqual([
      'first-run-stepper',
      'agents-step',
      'sign-in-step',
      'name-step',
      'permissions-step',
      'host-tools-step',
      'tools-line',
      'tunnel-program',
      'appearance-step',
      'mcp-step',
    ]);
    expect((manifest.ui?.panels ?? []).map(panel => `${panel.slot}.${panel.id}`)).toEqual([
      'daemon.status.first-run-stepper',
      'onboarding.step.agents-step',
      'onboarding.step.sign-in-step',
      'onboarding.step.name-step',
      'onboarding.step.permissions-step',
      'onboarding.step.host-tools-step',
      'onboarding.step.appearance-step',
      'onboarding.step.mcp-step',
      'home.needs.tools-line',
      'connections.tunnel-program.tunnel-program',
    ]);
    // The flow is drawn alone: no drawer, bars or side column.
    expect(manifest.ui?.screens?.find(screen => screen.id === 'flow')).toMatchObject({
      path: 'onboarding/setup',
      chrome: 'none',
    });
    expect(manifest.ui?.screens?.some(screen => screen.daemonless === true)).toBe(false);
    // Onboarding’s own pages: which AI (daemon, first), the machine’s name (daemon) and this device’s look (client).
    expect(manifest.onboarding).toEqual([
      expect.objectContaining({ id: 'agents' }),
      expect.objectContaining({ id: 'sign-in' }),
      expect.objectContaining({ id: 'name' }),
      expect.objectContaining({ id: 'permissions' }),
      expect.objectContaining({ id: 'host-tools', informational: true }),
      expect.objectContaining({ id: 'mcp', informational: true }),
      expect.objectContaining({ id: 'appearance', side: 'client' }),
    ]);
  });

  it('S-0373 S-0398 /d/<machine>/setup opens the machine-setup screen of that machine, the steps screen the first run offers', () => {
    const route = routeTable(screens).parse('/d/m1/setup');
    expect(route).toMatchObject({ kind: 'screen', daemon: 'm1', screen: { plugin: 'onboarding', id: 'setup' } });
    // The v4 screen's address answers too.
    expect(routeTable(screens).parse('/d/m1/onboarding/steps')).toMatchObject({
      kind: 'screen',
      daemon: 'm1',
      screen: { id: 'steps' },
    });
  });

  it('S-0504 the machine’s settings list a Setup entry that says how many steps are unanswered and links to the steps', async () => {
    expect(manifest.ui?.settings?.find(tab => tab.id === 'setup')).toMatchObject({ group: 'agents', label: 'Setup' });
    const client = {
      async call() {
        return {
          steps: [{ plugin: 'shells', id: 'nix', title: 'Shells', order: 80, state: 'pending' }],
          complete: false,
          setUp: false,
        };
      },
      subscribe: () => () => undefined,
    } as unknown as PluginClient;
    noteClientDaemon(client, 'd1');
    const Tab = createSetupTab(client);
    const view = await mount(<Tab />);
    await interact(() => new Promise(resolve => setTimeout(resolve, 5)));
    expect(view.container.textContent).toContain('1 setup step on this machine has not been looked at yet.');
    expect(view.container.querySelector('[data-onboarding-open-steps]')?.getAttribute('href')).toBe(
      '/d/d1/onboarding/setup',
    );
    await view.unmount();
  });
});
