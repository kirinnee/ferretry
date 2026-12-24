/**
 * AN OLDER FORM (`fy agenda add --kind form --field …`) SHOWS ITS FIELDS ON ITS PAGE: the whole ask carries none, so they are read from
 * the ferret's own agenda item; the answer goes out as WORDS (`formWords`) in an open-question answer, any field id, a skipped field told.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { FORM_ANSWER_LIMIT, formAnswer } from '../../../../app/lib/ask-answer.ts';
import { flushKept } from '../../../../app/hooks/use-kept.ts';
import { click, mountShell, spin, tableOf, typeInto } from '../../../support/app/agenda-mount.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/** Picks an option by its words inside the field with this id: a radio, a checkbox or a button. */
const pick = async (root: ParentNode, id: string, text: string): Promise<void> => {
  const where = root.querySelector(`[data-form-field="${id}"]`) as HTMLElement;
  const row = [...where.querySelectorAll<HTMLElement>('label, button')].find(each => each.textContent?.includes(text));
  if (row === undefined) throw new Error(`no option ${text} in ${id}`);
  const input = row.querySelector<HTMLInputElement>('input');
  await interact(() => (input ?? row).click());
  await spin();
};

const ITEM = 'GET /v1/ferrets/:ferretId/agenda/:id';

/** Invented fields with ids the store's own alphabet would refuse: a digit, a capital with a hyphen. */
const FIELDS = [
  { id: '1', type: 'one', label: 'Which region?', options: [{ label: 'North' }, { label: 'South' }] },
  {
    id: 'Region-a',
    type: 'many',
    label: 'Which alerts?',
    options: [{ label: 'Page' }, { label: 'Mail' }, { label: 'Chat' }],
  },
  { id: '3', type: 'text', label: 'Anything to add?' },
  { id: '4', type: 'yesno', label: 'Restart', name: 'Restart' },
];

const open = async (fields: unknown = FIELDS, table?: ReturnType<typeof tableOf>) => {
  const world = table?.world ?? askWorld();
  world.daemon.asks.A1 = full(1, { type: 'form', from: 'ferret-1' });
  world.daemon.routes = {
    [ITEM]: () => (typeof fields === 'function' ? fields() : fields instanceof Error ? fields : { id: 'A1', fields }),
  };
  const held = table ?? tableOf(world);
  mounted = await mountShell(<AskPage ask="A1" onBack={() => {}} runtime={held.runtime} />);
  await spin();
  const root = mounted.container;
  const posts = () => world.daemon.asked.filter(each => each.route === 'POST /v1/ferrets/:ferretId/agenda');
  return { root, posts, world, table: held };
};

describe('an older form on its page', () => {
  it('shows every field, read from the ferret’s own item, and not "write your answer in the box"', async () => {
    const { root, world } = await open();
    const text = root.textContent ?? '';
    for (const label of ['Which region?', 'Which alerts?', 'Anything to add?', 'Restart'])
      expect(text).toContain(label);
    expect(text).not.toContain('Write your answer in the message box below');
    expect(world.daemon.asked.some(each => each.route === ITEM && each.params?.ferretId === 'ferret-1')).toBe(true);
  });

  it('sends the numbered words: a pick-one, a pick-many, a skipped field; ids 1 and Region-a; this version', async () => {
    const { root, posts } = await open();
    await pick(root, '1', 'North');
    await pick(root, 'Region-a', 'Page');
    await pick(root, 'Region-a', 'Mail');
    await click(root, '[data-form-send]');
    await spin();
    expect(posts()).toHaveLength(1);
    expect(posts()[0]?.body).toEqual({
      action: 'resolve',
      id: 'A1',
      response: {
        kind: 'open-question',
        answer:
          '1. Which region: North\n2. Which alerts: Page, Mail\n3. Anything to add: (skipped)\n4. Restart: (skipped)',
      },
      askVersion: 1,
    });
  });

  it('refuses fields of another version than the ask on screen (a rewrite in between), and says so with Try again', async () => {
    const world = askWorld();
    world.daemon.asks.A1 = full(1, { type: 'form', from: 'ferret-1' });
    world.daemon.routes = { [ITEM]: () => ({ id: 'A1', askVersion: 2, fields: FIELDS }) };
    const table = tableOf(world);
    mounted = await mountShell(<AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />);
    await spin();
    expect(mounted.container.querySelector('[data-ask-form-failed]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-form-send]')).toBeNull();
  });

  it('keeps every pick when nobody knows the answer arrived', async () => {
    const { root, table } = await open();
    table.runtime.answers.give = async () => 'maybe';
    await pick(root, '1', 'North');
    await click(root, '[data-form-send]');
    await spin();
    expect(root.querySelector('[data-form-count]')?.textContent).toContain('1 of 4 answered');
  });

  it('a page opened again gives back the picks of questions that did not change', async () => {
    const first = await open();
    await pick(first.root, '1', 'South');
    await mounted?.unmount();
    mounted = null;
    const again = await open(FIELDS, first.table);
    expect(again.root.querySelector('[data-form-count]')?.textContent).toContain('1 of 4 answered');
  });

  it('words alone send it from the page\u2019s own box: every field told skipped, the words under the lines', async () => {
    const { root, posts } = await open();
    expect(root.querySelector('[data-form-send]')?.hasAttribute('disabled')).toBe(true);
    const box = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Your answer"]');
    expect(box).not.toBeNull();
    await typeInto(box as HTMLTextAreaElement, 'Not now, ask me Monday');
    expect(root.querySelector('[data-form-send]')?.hasAttribute('disabled')).toBe(false);
    await click(root, '[data-form-send]');
    await spin();
    const body = posts()[0]?.body as { response?: { answer?: string } } | undefined;
    const answer = body?.response?.answer ?? '';
    expect(answer).toBe(
      '1. Which region: (skipped)\n2. Which alerts: (skipped)\n3. Anything to add: (skipped)\n4. Restart: (skipped)\n\nNot now, ask me Monday',
    );
  });

  it('recovers when the fields were of another version: Try again reads them at the version on screen', async () => {
    let version = 2;
    const { root, world } = await open(() => ({ id: 'A1', askVersion: version, fields: FIELDS }));
    expect(root.querySelector('[data-ask-form-failed]')).not.toBeNull();
    version = 1;
    await click(root, '[data-ask-form-failed] button');
    await spin();
    expect(root.querySelector('[data-ask-form-failed]')).toBeNull();
    expect(root.querySelector('[data-form-send]')).not.toBeNull();
    expect(world.daemon.asked.filter(each => each.route === ITEM).length).toBeGreaterThanOrEqual(2);
  });

  it('says it when the questions cannot be read, offers Try again, and sends nothing', async () => {
    const { root, posts } = await open(Object.assign(new Error('down'), { status: 500, code: 'refused' }));
    expect(root.querySelector('[data-ask-form-failed]')?.textContent).toContain('Couldn’t read the questions');
    expect(root.querySelector('[data-ask-form-failed] button')?.textContent).toBe('Try again');
    expect(posts()).toHaveLength(0);
  });
});

describe('the words of an older form', () => {
  const source = { id: 'A1', type: 'form', from: 'ferret-1', about: { kind: 'machine' }, version: 3 } as never;
  const fields = FIELDS as never;

  it('put the typed words under the lines after an empty line', () => {
    const made = formAnswer(source, fields, { type: 'form', values: { '1': 'South' } }, ' Thanks ');
    expect('body' in made && made.body).toEqual({
      action: 'resolve',
      id: 'A1',
      response: {
        kind: 'open-question',
        answer:
          '1. Which region: South\n2. Which alerts: (skipped)\n3. Anything to add: (skipped)\n4. Restart: (skipped)\n\nThanks',
      },
      askVersion: 3,
    });
  });

  it('with nothing picked and only words typed, tell every field skipped and keep the words', () => {
    const made = formAnswer(source, fields, { type: 'form', values: {} }, 'Just this');
    expect('body' in made && JSON.stringify(made.body)).toContain('4. Restart: (skipped)\\n\\nJust this');
  });

  it('send nothing over the cap, and say by how much', () => {
    const made = formAnswer(source, fields, { type: 'form', values: { '1': 'South' } }, 'x'.repeat(FORM_ANSWER_LIMIT));
    expect('over' in made && made.over).toBeGreaterThan(0);
  });
});

describe('the picks of an older form on a page that closed under him', () => {
  const closedAskWith = async (waiting: boolean) => {
    const { root, world, table } = await open();
    await pick(root, '1', 'South');
    flushKept();
    const daemon = table.runtime.connection.daemonId;
    if (waiting) {
      // This device's own answer for the same ask stands in the outbox (queued before a reload, never delivered yet).
      await table.backend.put({
        format: 1,
        id: 'r-1',
        daemonId: daemon,
        ferretId: 'ferret-1',
        itemId: 'A1',
        request: { route: 'act', body: { action: 'dismiss', id: 'A1' } },
        createdAt: '2026-12-24T10:00:00.000Z',
        seq: 1,
      });
      await table.answers.outbox.load();
    }
    await mounted?.unmount();
    mounted = null;
    world.daemon.asks.A1 = full(1, { type: 'form', from: 'ferret-1', state: 'answered' });
    mounted = await mountShell(<AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />);
    await spin(20);
    return mounted.container;
  };

  it('are shown with their question under "not sent" when another device answered', async () => {
    const root = await closedAskWith(false);
    const block = root.querySelector('[data-ask-unsent]')?.textContent ?? '';
    expect(block).toContain('You had started an answer here. It was not sent:');
    expect(block).toContain('Which region?');
    expect(block).toContain('South');
  });

  it('are NOT called unsent while this device’s own answer for the ask waits in the outbox', async () => {
    const root = await closedAskWith(true);
    expect(root.querySelector('[data-ask-unsent]')).toBeNull();
  });

  it('Remove takes them away for good, and Undo brings them back', async () => {
    const root = await closedAskWith(false);
    await click(root, '[data-ask-unsent-remove]');
    expect(root.querySelector('[data-ask-unsent]')).toBeNull();
    await click(root, '[data-left-undo-button]');
    expect(root.querySelector('[data-ask-unsent]')?.textContent).toContain('South');
  });
});
