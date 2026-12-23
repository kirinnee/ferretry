import { afterEach, describe, expect, it } from 'bun:test';
import { useSlotPanelUsable } from '../../../src/shell/views.tsx';
import { WithSlotPanels } from '../../../src/testing/slot-panels.tsx';
import { type Mounted, mount } from '../../support/dom.ts';

/**
 * WHETHER ONE PLUGIN'S PANEL IS PLACED AND MAY RUN HERE (`useSlotPanelUsable`): what a line drawn by another plugin asks before it
 * leaves its own copy out of the first page ("said once", and only while the one that says it can be drawn).
 */

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const Probe = ({ plugin, id }: { readonly plugin?: string; readonly id?: string }) => (
  <output data-usable={String(useSlotPanelUsable('d', 'home.needs', plugin, id))} />
);
type Slots = Parameters<typeof WithSlotPanels>[0]['slots'];
const placed: Slots = { 'home.needs': [{ plugin: 'logins', id: 'signed-out', view: () => null }] };
const usable = async (blocked: Record<string, string>, plugin?: string, id?: string, slots: Slots = placed) => {
  mounted = await mount(
    <WithSlotPanels blocked={blocked} slots={slots}>
      <Probe {...(plugin === undefined ? {} : { plugin })} {...(id === undefined ? {} : { id })} />
    </WithSlotPanels>,
  );
  return mounted.container.querySelector('output')?.getAttribute('data-usable');
};

describe('one plugin’s panel in a slot', () => {
  it('is usable when that plugin places it and may run', async () => {
    expect(await usable({}, 'logins', 'signed-out')).toBe('true');
  });
  it('is not usable when another plugin placed it, another panel of the plugin did, or nothing is placed', async () => {
    expect(await usable({}, 'warden', 'signed-out')).toBe('false');
    await mounted?.unmount();
    expect(await usable({}, 'logins', 'paused')).toBe('false');
    await mounted?.unmount();
    expect(await usable({}, 'logins', 'signed-out', {})).toBe('false');
  });
  it('is not usable while the plugin is blocked on this machine (off, missing, paused)', async () => {
    expect(await usable({ logins: 'Logins is off on this computer.' }, 'logins', 'signed-out')).toBe('false');
  });
});
