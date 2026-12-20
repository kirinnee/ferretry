import { beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, mount, WithSlotPanels } from '@ferretry/app/testing';
import { AddRegistryEntry } from '../../../../app/features/registries/registry-row-tools.tsx';
import { ADD_LIST_STATES, REGISTRY_ADD_LIST_SLOT } from '../../../../contract/index.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../support/registry-client.ts';

ensureDom();

beforeEach(() => {
  document.body.replaceChildren();
});

const placed = (plugin: string, id: string) => ({
  plugin,
  id,
  view: () => <i data-test-row={`${plugin}.${id}`} />,
});

describe('the public lists in "Add a registry"', () => {
  it('draws one row per plugin that fills the slot, in the order they are placed, and names none of them itself', async () => {
    // Arrange
    const host = { connection: daemonConnection({ daemonId: 'alpha' }), createClient: async () => fakeClient({}) };

    // Act
    const view = await mount(
      <WithSlotPanels slots={{ [REGISTRY_ADD_LIST_SLOT]: [placed('first', 'one'), placed('second', 'two')] }}>
        <AddRegistryEntry host={host} />
      </WithSlotPanels>,
    );

    // Assert
    const rows = [...document.querySelectorAll('[data-test-row]')].map(row => row.getAttribute('data-test-row'));
    expect(rows).toEqual(['first.one', 'second.two']);
    await view.unmount();
  });

  it('draws nothing in the slot when no plugin fills it', async () => {
    // Arrange
    const host = { connection: daemonConnection({ daemonId: 'alpha' }), createClient: async () => fakeClient({}) };

    // Act
    const view = await mount(
      <WithSlotPanels slots={{}}>
        <AddRegistryEntry host={host} />
      </WithSlotPanels>,
    );

    // Assert
    expect(document.querySelector('[data-slot]')).toBeNull();
    await view.unmount();
  });

  it('gives every row the same four states to say where it stands', () => {
    expect(REGISTRY_ADD_LIST_SLOT).toBe('registry.add-list');
    expect(ADD_LIST_STATES).toEqual(['off', 'reading', 'on', 'failed']);
  });
});
