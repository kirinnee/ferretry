/** Opening the Agenda over what is there: going to an address, the list one Back step behind an item. */
import { afterEach, describe, expect, it } from 'bun:test';
import { type ScreenRef, ScreenHrefProvider } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import { useAgendaOverlay } from '../../../app/lib/use-agenda-overlay.ts';

ensureDom();

const screens: ScreenRef[] = [
  { plugin: 'agenda', id: 'agenda', path: 'agenda', label: 'Agenda', layer: 'overlay' },
  { plugin: 'agenda', id: 'agenda-ask', path: 'agenda/:ferret/:ask', label: 'Agenda', layer: 'overlay' },
];
const href = (daemon: unknown, _plugin: unknown, screen: unknown, params?: Record<string, string>): string =>
  screen === 'agenda' ? `/d/${String(daemon)}/agenda` : `/d/${String(daemon)}/agenda/${params?.ferret}/${params?.ask}`;

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const draw = async () => {
  let seen: ReturnType<typeof useAgendaOverlay> | undefined;
  const Probe = () => {
    seen = useAgendaOverlay();
    return null;
  };
  window.history.replaceState(null, '', '/d/d1/page');
  mounted = await mount(
    <ScreenHrefProvider href={href as never}>
      <RouterProvider screens={screens}>
        <Probe />
      </RouterProvider>
    </ScreenHrefProvider>,
  );
  if (seen === undefined) throw new Error('no hook');
  return () => seen as ReturnType<typeof useAgendaOverlay>;
};

describe('useAgendaOverlay', () => {
  it('opens the whole Agenda by going to its address', async () => {
    const hook = await draw();
    await interact(() => hook().open({ daemon: 'd1' }));
    expect(window.location.pathname).toBe('/d/d1/agenda');
  });

  it('opens an item with the list one Back step behind it, and from the list the item is one step on', async () => {
    const hook = await draw();
    await interact(() => hook().open({ daemon: 'd1', ferret: 'f1', ask: 'A3' }));
    expect(window.location.pathname).toBe('/d/d1/agenda/f1/A3');
    await interact(() => window.history.back());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(window.location.pathname).toBe('/d/d1/agenda');
    await interact(() => hook().open({ daemon: 'd1', ferret: 'f1', ask: 'A4' }));
    expect(window.location.pathname).toBe('/d/d1/agenda/f1/A4');
    await interact(() => window.history.back());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(window.location.pathname, 'from the list, Back is the list, not the page').toBe('/d/d1/agenda');
  });

  it('opens an item ALONE when asked: one Back step is the page, not the list', async () => {
    const hook = await draw();
    await interact(() => hook().open({ daemon: 'd1', ferret: 'f1', ask: 'A3', alone: true }));
    expect(window.location.pathname).toBe('/d/d1/agenda/f1/A3');
    await interact(() => window.history.back());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(window.location.pathname).toBe('/d/d1/page');
  });

  it('goes from item to item without piling up steps: the next item replaces the open one', async () => {
    const hook = await draw();
    await interact(() => hook().open({ daemon: 'd1', ferret: 'f1', ask: 'A3' }));
    await interact(() => hook().open({ daemon: 'd1', ferret: 'f1', ask: 'A4' }));
    await interact(() => hook().open({ daemon: 'd1', ferret: 'f2', ask: 'A5' }));
    expect(window.location.pathname).toBe('/d/d1/agenda/f2/A5');
    await interact(() => window.history.back());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(window.location.pathname, 'one Back is the list').toBe('/d/d1/agenda');
  });

  it('closes nothing when it is not drawn in an overlay', async () => {
    const hook = await draw();
    await interact(() => hook().close());
    expect(window.location.pathname).toBe('/d/d1/page');
  });
});
