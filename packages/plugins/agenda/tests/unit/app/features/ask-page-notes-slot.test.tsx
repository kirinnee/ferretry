/**
 * THE NOTES SLOT UNDER THE FACTS AT THE HEAD OF AN ITEM'S PAGE: any plugin may place a short note about the item there. The panel here is a
 * stand-in that records the props the page hands it; with none placed the page draws no box for the slot.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted, mount, ShellContext, WithViewPlace } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { AGENDA_ITEM_NOTES_SLOT } from '../../../../contract/index.ts';
import { spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const open = async (placed: boolean, over: Parameters<typeof full>[1] = {}) => {
  const table = tableOf(askWorld());
  table.world.daemon.asks.A1 = full(1, { from: 'ferret-1', ...over });
  const seen: Record<string, unknown>[] = [];
  const panel = { plugin: 'any', id: 'note', order: 1 };
  const shell = {
    runtime: {
      surfaces: [{ id: 'any', manifest: { ui: { renderers: [] } } }],
      uiHidden: () => false,
      appHook: () => undefined,
      subscribe: () => () => undefined,
      version: () => 0,
      titleOf: (plugin: string) => plugin,
      blockedLine: () => undefined,
      pluginOff: () => false,
      waiting: () => false,
      connection: () => ({ kind: 'connected' }),
      reach: () => ({}),
      place: () => null,
      half: () => ({
        kind: 'ready',
        renderers: {},
        panels: {
          [panel.id]: (props: Record<string, unknown>) => {
            seen.push(props);
            return <div data-probe="note" />;
          },
        },
      }),
    },
    views: { screens: new Map() },
    routes: { href: () => undefined },
    plan: {
      panels: (slot: string) => (placed && slot === AGENDA_ITEM_NOTES_SLOT ? [panel] : []),
      named: () => undefined,
    },
  } as never;
  mounted = await mount(
    <ShellContext.Provider value={shell}>
      <WithViewPlace place={null as never}>
        <RouterProvider>
          <AskPage ask="A1" onBack={() => undefined} runtime={table.runtime} />
        </RouterProvider>
      </WithViewPlace>
    </ShellContext.Provider>,
  );
  await spin();
  return { root: mounted.container as HTMLElement, seen };
};

describe('the notes slot of an item', () => {
  it('places a panel under the facts at the head, above the parts, and hands it the item and a stamp', async () => {
    const { root, seen } = await open(true);
    const note = root.querySelector('[data-slot="agenda.item-notes"] [data-probe="note"]');
    expect(note).not.toBeNull();
    const follows = (first: Element | null, second: Element | null): boolean =>
      ((first?.compareDocumentPosition(second as Node) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(follows(root.querySelector('.fy-ask-state'), note)).toBe(true);
    expect(follows(note, root.querySelector('.fy-ask-parts'))).toBe(true);
    expect(seen.at(-1)).toMatchObject({ subject: 'A1', ferret: 'ferret-1' });
    expect(typeof seen.at(-1)?.stamp).toBe('string');
  });

  it('offers no slot on what Ferretry itself asks about a ferret: no ferret’s words stand above that yes', async () => {
    const { root, seen } = await open(true, { raisedBy: 'daemon', raiser: 'gate' });
    expect(root.querySelector('.fy-ask-parts')).not.toBeNull();
    expect(root.querySelector('[data-slot="agenda.item-notes"]')).toBeNull();
    expect(seen).toEqual([]);
  });

  it('draws no box for the slot where no panel is placed', async () => {
    const { root } = await open(false);
    expect(root.querySelector('[data-slot="agenda.item-notes"]')).toBeNull();
  });
});
