import { afterEach, beforeEach, describe, it } from 'bun:test';
import should from 'should';
import { forgetStoodPress, STOOD_STILL } from '@ferretry/app';
import { interact, mount, type Mounted } from '@ferretry/app/testing';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { AsksRulesFile } from '../../../contract/rules.ts';
import { RulesService } from '../../../daemon/lib/rules/service.ts';
import { RulesPanel } from '../../../app/features/asks/rules-panel.tsx';
import { createItemRulesPanel } from '../../../app/features/asks/item-rules.tsx';

const mounted: Mounted[] = [];
const stoodStill = STOOD_STILL.ms;
// An Approve counts at once here; the row about a second tap gives it its time back.
beforeEach(() => {
  STOOD_STILL.ms = 0;
  forgetStoodPress();
});
afterEach(async () => {
  STOOD_STILL.ms = stoodStill;
  for (const each of mounted.splice(0)) await each.unmount();
});
const settle = async () => {
  await interact(async () => {
    for (let turn = 0; turn < 40; turn++) await new Promise(resolve => setImmediate(resolve));
  });
};
const press = async (root: Element, selector: string, name: string) => {
  const button = [...root.querySelectorAll<HTMLButtonElement>(selector)].find(
    each => each.textContent?.trim() === name,
  );
  should(button).not.equal(undefined);
  await interact(() => button?.click());
  await settle();
};
const world = async () => {
  const listeners = new Set<() => void>();
  let quiet = false;
  const service = new RulesService({
    state: new MemoryStateFolder().port([AsksRulesFile]),
    now: () => '2026-10-01T00:00:00Z',
    agenda: { isOwnOpen: async () => true, clearNotices: async () => undefined, close: async () => undefined },
    changed: () => {
      if (!quiet) for (const listener of listeners) listener();
    },
  });
  for (let at = 1; at <= 8; at++)
    await service.act('lead', 'ferret', { action: 'add', words: `use plain words number ${String(at)}` });
  await service.act('lead', 'owner', { action: 'approve', ids: ['R1', 'R2', 'R3', 'R4', 'R5'] });
  await service.act('lead', 'ferret', { action: 'on', item: 'A1' });
  const bodies: unknown[] = [];
  const client = {
    call: async (route: string, request?: { body?: never }) => {
      if (route.startsWith('GET ')) return await service.read('lead', false);
      bodies.push(request?.body);
      return await service.act('lead', 'owner', request?.body as never);
    },
    subscribe: (_event: unknown, listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as PluginClient;
  const Item = createItemRulesPanel(client);
  const show = async (props: object = { subject: 'A1', ferret: 'lead' }) => {
    const view = await mount(<Item {...(props as PanelProps)} />);
    mounted.push(view);
    await settle();
    return view.container;
  };
  return {
    client,
    service,
    bodies,
    show,
    whileQuiet: async (run: () => Promise<unknown>) => {
      quiet = true;
      try {
        await run();
      } finally {
        quiet = false;
      }
    },
  };
};

describe('rules on the chosen item', () => {
  it('should draw only on its explicit item, fold five old rules, and keep their Change and Remove', async () => {
    const w = await world();
    for (const props of [{}, { subject: 'A1' }, { subject: 'A2', ferret: 'lead' }]) {
      const root = await w.show(props);
      should(root.querySelector('[data-ferret-rules]')).equal(null);
    }
    const root = await w.show();
    const fold = root.querySelector('details');
    should(fold?.getAttribute('open')).equal(null);
    should(fold?.querySelector('summary')?.textContent).containEql('5 already in force');
    should(root.querySelectorAll('[data-rules-waiting] [data-rule]')).have.length(3);
    // The page of an item has a Got it of its own, and the tab has none: only there the boxes say what it does not do.
    const sentence = 'The “Got it” button does not approve rules.';
    should(root.querySelector('[data-rules-waiting]')?.textContent).containEql(sentence);
    const explanation = [...root.querySelectorAll('[data-rules-waiting] p')].find(
      line => line.textContent === sentence,
    );
    should(explanation?.classList.contains('text-fg')).equal(true);
    const tab = await mount(<RulesPanel client={w.client} ferret="lead" />);
    mounted.push(tab);
    await settle();
    should(tab.container.querySelector('[data-rules-waiting]')?.textContent).not.containEql('Got it');
    await press(root, '[data-rule="R1"] button', 'Change');
    should(root.querySelector('textarea')).not.equal(null);
    await press(root, '[data-rule="R1"] button', 'Cancel');
    await press(root, '[data-rule="R1"] button', 'Remove');
    await press(root, '[data-rule="R1"] button', 'Yes, remove');
    should((await w.service.read('lead', false)).inForce).have.length(4);
  });

  it('should refresh the tab and a second page after Approve on the item', async () => {
    const w = await world();
    const root = await w.show();
    const second = await w.show();
    const tab = await mount(<RulesPanel client={w.client} ferret="lead" />);
    mounted.push(tab);
    await settle();
    await press(root, '[data-rule="R6"] button', 'Approve');
    for (const surface of [root, second, tab.container]) {
      should(surface.querySelector('[data-rules-waiting] [data-rule="R6"]')).equal(null);
      should(surface.querySelector('[data-rules-in-force] [data-rule="R6"]')).not.equal(null);
      should(surface.querySelector('[data-rule="R6"] [data-rule-acts]')?.textContent).containEql('Change');
    }
    should(w.bodies).deepEqual([{ action: 'approve', ids: ['R6'] }]);
  });
  it('should approve only the rules on that screen when another arrives meanwhile', async () => {
    // Arrange
    const w = await world();
    const root = await w.show();
    await w.whileQuiet(() => w.service.act('lead', 'ferret', { action: 'add', words: 'always use metric units' }));
    // Act
    await press(root, 'button', 'Approve all 3');
    // Assert
    should(w.bodies).deepEqual([{ action: 'approve', ids: ['R6', 'R7', 'R8'] }]);
    should(root.querySelectorAll('[data-rules-waiting] [data-rule]')).have.length(1);
    should(root.querySelector('[data-rules-waiting] [data-rule="R9"]')).not.equal(null);
  });

  it('should take a second tap right after an Approve as no yes to the next rule, nor to all, and say so', async () => {
    // Arrange
    const w = await world();
    const root = await w.show();
    await press(root, '[data-rule="R6"] button', 'Approve');
    should(document.activeElement).equal(root.querySelector('[data-rule="R7"] button'));
    STOOD_STILL.ms = 60_000;
    for (const [selector, name] of [
      ['[data-rule="R7"] button', 'Approve'],
      ['button', 'Approve all 2'],
    ] as const) {
      // Act
      await press(root, selector, name);
      // Assert
      should(root.querySelector('[data-press-said]')?.textContent).equal('Too soon, not sent. Press again.');
      should(w.bodies).deepEqual([{ action: 'approve', ids: ['R6'] }]);
    }
    STOOD_STILL.ms = 0;
    await press(root, 'button', 'Approve all 2');
    should(w.bodies).have.length(2);
    should(root.querySelector('[data-rules-waiting]')).equal(null);
  });

  it('should send nothing at the first Approve all after a rule came in under it, and all four at the next', async () => {
    // Arrange
    const w = await world();
    const root = await w.show();
    await interact(() => w.service.act('lead', 'ferret', { action: 'add', words: 'always use metric units' }));
    await settle();
    // Act
    await press(root, 'button', 'Approve all 4');
    // Assert
    should(root.querySelector('[data-press-said]')?.textContent).startWith('Not sent: this changed');
    should(w.bodies).deepEqual([]);
    await press(root, 'button', 'Approve all 4');
    should(w.bodies).deepEqual([{ action: 'approve', ids: ['R6', 'R7', 'R8', 'R9'] }]);
  });

  it('should refuse words changed since the look and show the new words', async () => {
    // Arrange
    const w = await world();
    const root = await w.show();
    await w.whileQuiet(() =>
      w.service.act('lead', 'ferret', { action: 'replace', id: 'R6', words: 'use clear words always' }),
    );
    // Act
    await press(root, '[data-rule="R6"] button', 'Approve');
    // Assert
    should(root.querySelector('[data-rules-refused]')?.textContent).containEql('Nothing was approved');
    should(root.querySelector('[data-rule="R9"] [data-rule-words]')?.textContent).equal('use clear words always');
    should((await w.service.read('lead', false)).inForce).have.length(5);
  });
});
