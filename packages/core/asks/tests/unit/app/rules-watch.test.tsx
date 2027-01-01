/** Rules that cannot be read are not missed while the Rules tab is shut: the tab stands among the ferret's tabs with the mark of an error. */
import { afterEach, describe, expect, it } from 'bun:test';
import { FerretWorkspaceActionsProvider } from '@ferretry/app';
import { interact, type Mounted, mount, WorkspaceInstances, WorkspaceInstancesProvider } from '@ferretry/app/testing';
import type { RulesClient } from '../../../app/features/asks/rules-api.ts';
import { RulesWatch } from '../../../app/features/asks/rules-watch.tsx';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});
const settle = (): Promise<void> =>
  interact(async () => {
    for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setImmediate(resolve));
  });

const RULE = { id: 'R1', words: 'Use metric.', at: '2026-12-24T22:30:00.000Z', writtenBy: 'owner' };

async function chatOf(answer: () => unknown, places: readonly string[] = ['rules']) {
  const tabs = new WorkspaceInstances();
  const told = new Set<() => void>();
  const client: RulesClient = {
    subscribe: ((_event: unknown, handler: () => void) => {
      told.add(handler);
      return () => told.delete(handler);
    }) as unknown as RulesClient['subscribe'],
    call: (async () => answer()) as unknown as RulesClient['call'],
  };
  mounted = await mount(
    <WorkspaceInstancesProvider store={tabs}>
      <FerretWorkspaceActionsProvider
        canControl
        daemon="d1"
        ferret="f1"
        showPanel={() => {}}
        shows={id => places.includes(id)}
      >
        <RulesWatch client={client} ferret="f1" />
      </FerretWorkspaceActionsProvider>
    </WorkspaceInstancesProvider>,
  );
  await settle();
  const changed = async (): Promise<void> => {
    await interact(() => {
      for (const each of told) each();
    });
    await settle();
  };
  return { tabs, changed, box: mounted.container };
}

describe('the watch over a ferret’s rules', () => {
  it('draws nothing and opens no tab while the rules can be read, are none, or the computer does not answer', async () => {
    for (const answer of [
      () => ({ inForce: [RULE], waiting: [] }),
      () => ({ inForce: [], waiting: [] }),
      () => {
        throw new Error('404 not found');
      },
    ]) {
      const { tabs, box } = await chatOf(answer);
      expect(tabs.list()).toEqual([]);
      expect(box.textContent).toBe('');
      await mounted?.unmount();
      mounted = undefined;
    }
  });

  it('a damaged file, or a rule this app cannot read, puts the Rules tab there with an error mark, without going to it', async () => {
    for (const wrong of [
      { inForce: [], waiting: [], damaged: 'damaged' },
      { inForce: [RULE], waiting: [{ nonsense: true }] },
    ]) {
      const { tabs } = await chatOf(() => wrong);
      expect(tabs.list()).toEqual([{ key: 'asks.rules', panel: 'asks.rules', label: 'Rules', status: 'error' }]);
      expect(tabs.active(), 'the person stays where they are').toBe('');
      await mounted?.unmount();
      mounted = undefined;
    }
  });

  it('the mark goes when the file is mended, and the tab stays', async () => {
    let answer: unknown = { inForce: [], waiting: [], damaged: 'damaged' };
    const { tabs, changed } = await chatOf(() => answer);
    answer = { inForce: [RULE], waiting: [] };
    await changed();
    expect(tabs.list()).toEqual([{ key: 'asks.rules', panel: 'asks.rules', label: 'Rules' }]);
  });

  it('a layout without the Rules tab gets no tab that leads nowhere', async () => {
    const { tabs } = await chatOf(() => ({ inForce: [], waiting: [], damaged: 'damaged' }), ['ferret-info']);
    expect(tabs.list()).toEqual([]);
  });
});
