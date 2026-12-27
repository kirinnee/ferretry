/** The `agenda` Settings tab: the categories and quiet hours of what may buzz on this device, over the device's one filter store. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { deviceFilterStore } from '../../../app/lib/device-filter-store.ts';
import { createAgendaSettings } from '../../../app/views/agenda-settings.tsx';
import { tableOf, typeInto } from '../../support/app/agenda-mount.tsx';
import { parkLongWaits } from '../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

describe('the agenda Settings tab', () => {
  it('draws the filter and writes a category and the quiet hours to the device’s one store', async () => {
    // The store is one per page: start from quiet hours off whatever an earlier test in the run left.
    deviceFilterStore().set({ quietHours: { enabled: false } });
    const Settings = createAgendaSettings(tableOf().runtime);
    mounted = await mount(<Settings {...(undefined as never as Record<string, never>)} />);
    const root = mounted.container;
    const before = JSON.stringify(deviceFilterStore().get());
    const first = must(root.querySelector<HTMLElement>('input[type="checkbox"], [role="switch"]'), 'a category');
    await interact(() => first.click());
    const categoryChanged = JSON.stringify(deviceFilterStore().get());
    expect(categoryChanged).not.toBe(before);
    const quiet = must(
      root.querySelector<HTMLElement>('button[role="switch"]:last-of-type, button[role="switch"]'),
      'quiet hours',
    );
    const switches = [...root.querySelectorAll<HTMLElement>('button[role="switch"]')];
    await interact(() => (switches.at(-1) ?? quiet).click());
    expect(deviceFilterStore().get().quietHours.enabled).toBe(true);
    const start = must(root.querySelector<HTMLInputElement>('input[type="time"]'), 'start time');
    await typeInto(start, '21:30');
    expect(deviceFilterStore().get().quietHours.startMinute).toBe(21 * 60 + 30);
  });
});
