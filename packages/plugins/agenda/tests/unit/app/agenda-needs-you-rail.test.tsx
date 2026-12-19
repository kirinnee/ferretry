/**
 * THE NEEDS-YOU PANEL IN A RAIL: the shell says which form it is drawn in (`useNavForm`), and in a narrow rail the panel is
 * one labelled icon per ferret. The form is the shell's own context, which only its nav column sets, so this suite stands in
 * for that one hook and puts the real one back afterwards (a module replaced here would otherwise reach every later suite).
 */

import { afterAll, describe, expect, it, mock } from 'bun:test';
import * as realApp from '@ferretry/app';
import { deviceViewHarness, ensureDom, fakeReachRow, interact, mount } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { askWorld, page, row } from '../../support/app/ask-world.ts';
import { AGENDA_SCREENS, goTo, here, spin, tableOf } from '../../support/app/agenda-mount.tsx';

ensureDom();

const real = { ...realApp };
mock.module('@ferretry/app', () => ({ ...real, useNavForm: () => 'rail' }));
afterAll(() => {
  mock.module('@ferretry/app', () => real);
});

const A = `fy_daemon_${'a'.repeat(43)}`;

describe('the Needs-you panel in a rail', () => {
  it('draws one labelled icon per ferret, and a tap goes to its oldest ask', async () => {
    const { agendaNeedsYouPanel } = await import('../../../app/views/agenda-needs-you-panel.tsx');
    goTo('/');
    const table = tableOf(
      askWorld({
        '': page([
          row(1, { from: 'ferret-1', at: '2026-12-09T10:05:00.000Z' }),
          row(2, { from: 'ferret-1', at: '2026-12-09T10:01:00.000Z' }),
        ]),
      }),
      A,
    );
    const harness = deviceViewHarness({ plugin: 'agenda', fragments: [] });
    harness.setRows([fakeReachRow({ daemon: A, client: table.runtime.client as unknown as PluginClient })]);
    const Panel = agendaNeedsYouPanel({});
    const mounted = await mount(
      <harness.Harness>
        <RouterProvider screens={AGENDA_SCREENS}>
          <Panel />
        </RouterProvider>
      </harness.Harness>,
    );
    await spin();
    const root = mounted.container;
    expect(root.querySelector('[data-sbar-needs-you-rail]')).not.toBeNull();
    expect(root.querySelector('[data-sbar-needs-you-group]')).toBeNull();
    const icon = root.querySelector('[data-sbar-needs-you="ferret-1"]') as HTMLElement;
    expect(icon.getAttribute('aria-label')).toBe('Ferret-1 — 2 open Inbox items');
    await interact(() => icon.click());
    expect(here()).toBe(`/d/${A}/agenda/ferret-1/A2`);
    await mounted.unmount();
  });
});
