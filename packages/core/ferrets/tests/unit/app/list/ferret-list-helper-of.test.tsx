/**
 * WHOSE HELPER A ROW IS, WHEREVER IT STANDS. A row nests only under a lead in the same group; a helper whose lead is pinned, waits on the owner,
 * ended or works in another folder stands at the top of its folder, and must not read there as a ferret of its own.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { deviceControls, type ScreenRef } from '@ferretry/app';
import { RouterProvider, WithAppHooks } from '@ferretry/app/testing';
import { FerretList } from '../../../../app/features/list/ferret-list.tsx';
import { leadsOutside, MAX_LEAD_READS } from '../../../../app/features/list/use-lead-titles.ts';
import type { LiveFerretsClient } from '../../../../app/lib/client.ts';
import {
  FERRETS_NEEDS_YOU_HOOK,
  type FerretSummary,
  type FerretsNeedsYou,
  listedOf,
} from '../../../../contract/index.ts';
import { interact, type Mounted, mount } from '../support/dom.ts';
import { listDaemon, summary } from './support.ts';

const SCREENS: readonly ScreenRef[] = [{ plugin: 'ferrets', id: 'ferrets', path: 'ferrets', label: 'Ferrets' }];
const lead = (over: Readonly<Record<string, unknown>> = {}): FerretSummary =>
  summary('lead-1', { name: 'lia', title: 'Lead task', folder: '/work/tree', mode: 'interactive', ...over });
const kid = (over: Readonly<Record<string, unknown>> = {}): FerretSummary =>
  summary('kid-1', { name: 'kai', title: 'Kid task', folder: '/work/tree', mode: 'auto', parent: 'lead-1', ...over });

const waits: FerretsNeedsYou = {
  subscribe: () => () => undefined,
  watch: () => () => undefined,
  needing: () => held,
};
const held = new Map([['lead-1', { count: 1, latestAt: '2026-11-01T11:00:00.000Z', ask: 'Which one?' }]]);

let mounted: Mounted | undefined;
beforeEach(() => localStorage.clear());
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  window.history.pushState(null, '', '/');
});

/** The list over these ferrets; `single` answers the read of ONE ferret, and every such read is counted. */
const draw = async (
  ferrets: readonly FerretSummary[],
  options: { readonly hook?: FerretsNeedsYou; readonly single?: (id: string) => unknown } = {},
): Promise<{ readonly root: HTMLElement; readonly asked: readonly string[] }> => {
  deviceControls().setDeviceControls({ sessionsMode: 'all', groupNeedsYou: true, showStopped: false, density: null });
  window.history.pushState(null, '', '/d/alpha/ferrets');
  const { client } = listDaemon(ferrets);
  const asked: string[] = [];
  const call = (async (
    route: string,
    init?: { readonly params?: { readonly ferretId?: string }; readonly quiet?: boolean },
  ) => {
    if (route !== 'GET /v1/ferrets/:ferretId') return await client.call(route as never, init as never);
    const id = init?.params?.ferretId ?? '';
    // Nobody pressed for it: a read that is not quiet may open the unlock window of a locked machine.
    expect(init?.quiet).toBe(true);
    asked.push(id);
    return await options.single?.(id);
  }) as LiveFerretsClient['call'];
  mounted = await mount(
    <WithAppHooks provided={options.hook === undefined ? {} : { [FERRETS_NEEDS_YOU_HOOK]: options.hook }}>
      <RouterProvider screens={SCREENS}>
        <FerretList client={{ ...client, call }} />
      </RouterProvider>
    </WithAppHooks>,
  );
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
  return { root: mounted.container, asked };
};

const says = (root: Element, id = 'kid-1'): string | null | undefined =>
  root.querySelector(`[data-sbar-session="${id}"] [data-sbar-helper-of]`)?.textContent;
const nested = (root: Element): boolean =>
  root.querySelector('.fy-sbar__children [data-sbar-session="kid-1"]') !== null;

describe('a helper whose lead does not stand over it', () => {
  it('should say whose helper it is when the lead is pinned', async () => {
    const { root, asked } = await draw([lead({ pinnedAt: '2026-11-01T11:00:00.000Z' }), kid()]);
    expect(nested(root)).toBe(false);
    expect(says(root)).toBe('auto helper of Lead task');
    expect(says(root, 'lead-1')).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it('should say it beside the name as well, for the list of one line, and not for a ferret of its own', async () => {
    const { root } = await draw([lead({ pinnedAt: '2026-11-01T11:00:00.000Z' }), kid()]);
    const sign = root.querySelector('[data-sbar-session="kid-1"] .fy-sbar__core > :first-child');
    expect(sign?.hasAttribute('data-sbar-helper-sign')).toBe(true);
    expect(sign?.getAttribute('title')).toBe('auto helper of Lead task');
    expect(sign?.querySelector('.sr-only')?.textContent).toBe('auto helper of Lead task, ');
    expect(root.querySelectorAll('[data-sbar-helper-sign]')).toHaveLength(1);
  });

  it('should say it when the lead waits on the owner', async () => {
    const { root } = await draw([lead(), kid()], { hook: waits });
    expect(root.querySelector('[data-sbar-needs-you-group] [data-sbar-session="lead-1"]')).not.toBeNull();
    expect(nested(root)).toBe(false);
    expect(says(root)).toBe('auto helper of Lead task');
  });

  it('should say it when the lead works in another folder', async () => {
    const { root } = await draw([lead({ folder: '/work/house' }), kid({ mode: 'interactive' })]);
    expect(nested(root)).toBe(false);
    expect(says(root)).toBe('helper of Lead task');
  });

  it('should say it when the lead has ended and is not drawn', async () => {
    const { root, asked } = await draw([lead({ state: 'stopped' }), kid()]);
    expect(root.querySelector('[data-sbar-session="lead-1"]')).toBeNull();
    expect(says(root)).toBe('auto helper of Lead task');
    expect(asked).toEqual([]);
  });

  it('should read a lead that the list does not hold once, for all its helpers', async () => {
    const { root, asked } = await draw([kid(), kid({ id: 'kid-2', folder: '/work/barn' })], { single: () => lead() });
    expect(says(root)).toBe('auto helper of Lead task');
    expect(says(root, 'kid-2')).toBe('auto helper of Lead task');
    expect(asked).toEqual(['lead-1']);
  });

  it('should still say that it is a helper when its lead cannot be read', async () => {
    const { root } = await draw([kid()], {
      single: () => Promise.reject(Object.assign(new Error('gone'), { status: 404 })),
    });
    expect(says(root)).toBe('auto helper of another ferret');
  });
});

describe('the leads that are read by their id', () => {
  it('should be each lead outside the rows once, none of a stopped row that is not drawn, and never more than the most', () => {
    const rows = [kid(), kid({ id: 'kid-2' }), kid({ id: 'kid-3', parent: 'lead-9', state: 'stopped' })].map(listedOf);
    expect(leadsOutside(rows, false)).toEqual(['lead-1']);
    expect(leadsOutside(rows, true)).toEqual(['lead-1', 'lead-9']);
    expect(leadsOutside([...rows, listedOf(lead())], false)).toEqual([]);
    const many = Array.from({ length: MAX_LEAD_READS + 5 }, (_, at) =>
      listedOf(kid({ id: `kid-${String(at)}`, parent: `lead-${String(at)}` })),
    );
    expect(leadsOutside(many, false)).toHaveLength(MAX_LEAD_READS);
  });
});
