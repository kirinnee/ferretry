/**
 * A HALF-FILLED AGENDA FORM SURVIVES A NEW PAGE LOAD (the app changes under an open page, or the phone drops it): what was picked and typed is
 * kept on this device under the form's own key, read again by a page that starts with an empty memory, gone once the machine has taken the
 * answer or with the machine, and storage that is denied changes nothing. Made-up content.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { flushKept, forgetKeptFor, KEPT_STORAGE_KEY } from '../../../../app/hooks/use-kept.ts';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { click, mountShell, spin, tableOf, typeInto } from '../../../support/app/agenda-mount.tsx';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const FIELDS = [
  { id: 'region', type: 'one', label: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] },
  { id: 'note', type: 'text', label: 'Anything else?' },
];
const round = () => ({
  id: 'A9',
  etag: 'etag-1',
  state: 'open',
  waiting: 'owner',
  topic: 'A7',
  agenda: {
    title: 'Night settings',
    topic: 'A7',
    premise: 'The night job needs your settings.',
    context: '',
    whereWeAre: 'Waiting for the form.',
    links: { tasks: [], artifacts: [] },
    rounds: [{ action: { type: 'form', fields: FIELDS } }],
  },
  action: { type: 'form', fields: FIELDS },
});
const setup = () => {
  const world = askWorld();
  world.daemon.asks.A9 = full(9, { type: 'agenda', from: undefined, about: { kind: 'machine' }, raiser: 'board' });
  world.daemon.agendas.A9 = round();
  return tableOf(world);
};
/** One page load: a table of its own is a runtime with an EMPTY memory, over the same machine and the same device storage. */
const load = async (table: ReturnType<typeof tableOf>): Promise<HTMLElement> => {
  mounted = await mountShell(<AskPage ask="A9" onBack={() => {}} runtime={table.runtime} />);
  return mounted.container;
};
const field = (root: ParentNode, id: string): HTMLElement =>
  root.querySelector(`[data-form-field="${id}"]`) as HTMLElement;
const pickEu = async (root: ParentNode): Promise<void> => {
  const row = [...field(root, 'region').querySelectorAll<HTMLElement>('label, button')].find(each =>
    each.textContent?.includes('EU'),
  );
  await interact(() => (row?.querySelector<HTMLInputElement>('input') ?? row)?.click());
  await spin();
};
const stored = (): Record<string, { text: string }> => {
  const raw = globalThis.localStorage.getItem(KEPT_STORAGE_KEY);
  return raw === null ? {} : (JSON.parse(raw) as { kept: Record<string, { text: string }> }).kept;
};

describe('a half-filled agenda form and a new page load', () => {
  it('keeps what was picked and typed, under the key of its round, and a page with an empty memory finds it', async () => {
    const table = setup();
    const daemon = table.runtime.connection.daemonId;
    let root = await load(table);
    await pickEu(root);
    await typeInto(field(root, 'note').querySelector('textarea') as HTMLTextAreaElement, 'kept words');
    flushKept();
    expect(Object.keys(stored())).toContain(`${daemon}/A9/form/1`);
    await mounted?.unmount();
    const again = tableOf(table.world);
    root = await load(again);
    expect(root.querySelector('[data-form-count]')?.textContent).toContain('2 of 2 answered');
    expect((field(root, 'note').querySelector('textarea') as HTMLTextAreaElement).value).toBe('kept words');
  });

  it('is gone from the device once the machine has taken the answer', async () => {
    const table = setup();
    const daemon = table.runtime.connection.daemonId;
    const root = await load(table);
    await pickEu(root);
    flushKept();
    expect(Object.keys(stored())).toContain(`${daemon}/A9/form/1`);
    await click(root, '[data-form-send]');
    await spin();
    flushKept();
    expect(Object.keys(stored()).filter(key => key.startsWith(`${daemon}/`))).toEqual([]);
  });

  it('stays when nobody knows the answer arrived (maybe): only a definite yes clears it', async () => {
    const table = setup();
    const daemon = table.runtime.connection.daemonId;
    (table.runtime.answers as { post: unknown }).post = async () => ({
      kept: false,
      outcome: Promise.resolve('maybe'),
    });
    const root = await load(table);
    await pickEu(root);
    await click(root, '[data-ask-more]');
    const item = [...document.body.querySelectorAll('[role="menu"] button')].find(
      each => each.textContent === 'Not needed',
    );
    await interact(() => (item as HTMLElement | undefined)?.click());
    await spin();
    await click(root, '[data-ask-close-it]');
    await spin();
    flushKept();
    expect(Object.keys(stored())).toContain(`${daemon}/A9/form/1`);
  });

  it('is gone with the machine: forgetting it empties what this device kept for it', async () => {
    const table = setup();
    const daemon = table.runtime.connection.daemonId;
    const root = await load(table);
    await pickEu(root);
    flushKept();
    expect(Object.keys(stored())).toContain(`${daemon}/A9/form/1`);
    forgetKeptFor(daemon);
    expect(Object.keys(stored()).filter(key => key.startsWith(`${daemon}/`))).toEqual([]);
  });

  it('works as before where storage is denied: the pick stays for the page load and nothing throws', async () => {
    const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('denied');
      },
    });
    try {
      const table = setup();
      let root = await load(table);
      await pickEu(root);
      flushKept();
      await mounted?.unmount();
      root = await load(table);
      expect(root.querySelector('[data-form-count]')?.textContent).toContain('1 of 2 answered');
    } finally {
      if (real !== undefined) Object.defineProperty(globalThis, 'localStorage', real);
    }
  });

  it('writes the format train F reads: one entry per kept text, format 1, under the machine id and a slash', async () => {
    const table = setup();
    const daemon = table.runtime.connection.daemonId;
    const root = await load(table);
    await pickEu(root);
    flushKept();
    const raw = JSON.parse(globalThis.localStorage.getItem(KEPT_STORAGE_KEY) ?? '{}') as { format?: number };
    expect(raw.format).toBe(1);
    // What train F's reader (readStored, restoreDraft) finds under this key, pinned as written.
    expect(stored()[`${daemon}/A9/form/1`]?.text).toBe(
      '{"shapes":["[\\"region\\",\\"one\\",\\"Which region?\\",null,[[\\"EU\\",null],[\\"US\\",null]]]","[\\"note\\",\\"text\\",\\"Anything else?\\",null,[]]"],"draft":{"region":"EU"}}',
    );
    expect(Object.keys(stored()).every(key => key.startsWith(`${daemon}/`))).toBe(true);
  });
});

describe('the words typed where there is no composer', () => {
  const ITEM = 'GET /v1/ferrets/:ferretId/agenda/:id';
  const OLDER = [{ id: '3', type: 'text', label: 'Anything to add?' }];
  const openOlder = async (table?: ReturnType<typeof tableOf>) => {
    const world = table?.world ?? askWorld();
    world.daemon.asks.A1 = full(1, { type: 'form', from: 'ferret-1' });
    world.daemon.routes = { [ITEM]: () => ({ id: 'A1', fields: OLDER }) };
    const held = table ?? tableOf(world);
    mounted = await mountShell(<AskPage ask="A1" onBack={() => {}} runtime={held.runtime} />);
    await spin();
    return { root: mounted.container as HTMLElement, table: held };
  };
  const box = (root: ParentNode) => root.querySelector('textarea[aria-label="Your answer"]') as HTMLTextAreaElement;

  it('are there after a new page load, and gone once the answer is taken', async () => {
    const first = await openOlder();
    const daemon = first.table.runtime.connection.daemonId;
    await typeInto(box(first.root), 'Not now, ask me Monday');
    flushKept();
    expect(Object.keys(stored())).toContain(`${daemon}/A1/words`);
    await mounted?.unmount();
    const again = await openOlder(tableOf(first.table.world));
    expect(box(again.root).value).toBe('Not now, ask me Monday');
    await click(again.root, '[data-form-send]');
    await spin();
    flushKept();
    expect(Object.keys(stored()).filter(key => key.startsWith(`${daemon}/`))).toEqual([]);
  });
});
