import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootShop, steps } from './support/ddd-steps.ts';
import type { RealDaemon } from './support/real-daemon.ts';

/**
 * ONE PLAN, ONE QUESTION, over a real daemon and the real `fy`: a ferret writes a plan that needs the owner's yes, and an item about the same task, in either
 * order. The owner's list has one row, and it is the ferret's own item with the yes on it.
 */
setDefaultTimeout(120_000);
let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootShop('');
});
afterAll(async () => await daemon?.dispose());

const NOW =
  'Your guests asked about this last week. I looked at how it works today and what it would cost you, and I wrote down what I will change.';
const add = async (title: string, lines: readonly string[]) => {
  const file = join(mkdtempSync(join(tmpdir(), 'item-')), 'item.yaml');
  const head = [
    `title: "${title}"`,
    `newTopic: "${title} topic"`,
    'overview: [{label: "Context", text: "Your shop."}]',
  ];
  writeFileSync(file, [...head, 'after: "I build it after your yes."', ...lines].join('\n'));
  return await daemon.fy('f1', ['agenda', 'add', '--file', file]);
};
const links = (id: string): string => `links: {tasks: [${id}]}`;
const gotIt = (now = NOW): string[] => ['type: got-it', `now: "${now}"`, 'tabs: not-needed'];
const BUILD = [
  'type: choice',
  `now: "${NOW}\\n\\nSay whether I build it."`,
  'tabs: not-needed',
  'options: [{label: "Build it", detail: "I start."}, {label: "No", detail: "Nothing changes."}]',
  'recommended: "Build it"',
  'why: "It is what you asked for."',
];

interface Row {
  readonly id: string;
  readonly title: string;
  readonly state: string;
}
const known = new Set<string>();
/** The rows that came into the owner's list since the last look. */
const fresh = async (): Promise<readonly Row[]> => {
  const all = JSON.parse((await daemon.call('GET', '/v1/agenda/asks?in=me')).text) as { readonly rows: readonly Row[] };
  const rows = all.rows.filter(row => row.state === 'open' && !known.has(row.id));
  for (const row of rows) known.add(row.id);
  return rows;
};
const actsOf = async (id: string): Promise<readonly { readonly thing: string }[]> =>
  (JSON.parse((await daemon.call('GET', `/v1/agendas/${id}`)).text) as { hung?: { thing: string }[] }).hung ?? [];

type Shop = ReturnType<typeof steps>;
const asked = async (shop: Shop, wish: string): Promise<string> => {
  const made = await shop.ran(
    ...(['owner', 'task', 'new', wish, '--kind', 'feature', '--ask', `Please do this: ${wish}.`] as const),
    ...(['--ask-source', 'the owner', '--assignee', 'f1', '--json'] as const),
  );
  return (made.json as { task: { id: string } }).task.id;
};
const planned = async (shop: Shop, id: string): Promise<void> => {
  await shop.triage(id);
  await shop.plan(id);
};

const ORDERS: readonly (readonly [string, string, (id: string) => ReturnType<typeof add>, 'item' | 'plan'])[] = [
  [
    'an item that links the task, then the plan',
    'Delivery day',
    id => add('Delivery day', [...gotIt(), links(id)]),
    'item',
  ],
  [
    'an item that asks "Build it?", then the plan',
    'Garden fence',
    id => add('Garden fence', [...BUILD, links(id)]),
    'item',
  ],
  [
    'the plan, then an item that links the task',
    'Doorbell chime',
    id => add('Doorbell chime', [...gotIt(), links(id)]),
    'plan',
  ],
  [
    'the plan, then an item that names the task in its words',
    'Bread recipe',
    id => add('Bread recipe', gotIt(`The plan of the recipe (&${id}) is ready. ${NOW}`)),
    'plan',
  ],
];
for (const [name, title, item, first] of ORDERS)
  it(`${name}: one row, the ferret's own, with the yes on it`, async () => {
    const shop = steps(daemon);
    const id = await asked(shop, title);
    if (first === 'item') expect((await item(id)).code).toBe(0);
    await planned(shop, id);
    if (first === 'plan') expect((await item(id)).code).toBe(0);
    const rows = await fresh();
    expect(rows.map(row => row.title)).toEqual([title]);
    expect((await actsOf(rows[0]?.id ?? '')).map(act => act.thing)).toEqual([id]);
  });

<<<<<<< 3125e9c0d93b3dc90176566803c57050718a4024
it('the owner answers the item, its ferret closes it: the plan is let go and stands on the next item at once', async () => {
  const shop = steps(daemon);
  const id = await asked(shop, 'Elm door');
  expect((await add('Elm door', [...BUILD, links(id)])).code).toBe(0);
  await planned(shop, id);
  const [item] = await fresh();
  const host = item?.id ?? '';
  const read = JSON.parse((await daemon.call('GET', `/v1/agendas/${host}`)).text) as {
    readonly etag: string;
    readonly action: { readonly options: readonly { readonly id: string }[] };
  };
  const reply = { type: 'choice', choice: read.action.options[0]?.id };
  const pressed = await daemon.call(
    'POST',
    `/v1/agendas/${host}/answer`,
    { etag: read.etag, reply },
    { 'x-fy-request-id': 'press-elm' },
  );
  expect([pressed.status, pressed.text]).toEqual([200, expect.any(String)]);
  expect(await fresh()).toEqual([]);
  expect((await daemon.fy('f1', ['agenda', 'done', host])).code).toBe(0);
  // It is seen on an item only, so it is no row by itself.
  expect([await fresh(), await actsOf(host)]).toEqual([[], []]);
  expect((await add('Which paint it gets', [...gotIt(), links(id)])).code).toBe(0);
  const [next] = await fresh();
  expect((await actsOf(next?.id ?? '')).map(act => act.thing)).toEqual([id]);
=======
/** The code and the words, so that a red row says why. */
const said = async (run: ReturnType<typeof add>): Promise<readonly [number, string]> => {
  const { code, out, err } = await run;
  return [code, out + err];
};
it('the ferret closes the item that shows a plan: the answer of that very command says what nobody sees now', async () => {
  const shop = steps(daemon);
  const id = await asked(shop, 'Birch gate');
  expect(await said(add('Birch gate', [...gotIt(), links(id)]))).toEqual([0, expect.any(String)]);
  await planned(shop, id);
  const [item] = await fresh();
  const closed = await daemon.fy('f1', ['agenda', 'done', item?.id ?? '', '--reason', 'said elsewhere']);
  expect([closed.code, closed.out + closed.err]).toEqual([0, expect.any(String)]);
  expect(closed.out).toContain(
    `the spec of &${id} still waits for the owner's yes, and no open item of yours shows it now`,
  );
  // On an item again: nothing is missing, so closing another one says nothing.
  expect(await said(add('Red paint for Sunday', [...gotIt(), links(id)]))).toEqual([0, expect.any(String)]);
  expect(await said(add('Oak seats', gotIt()))).toEqual([0, expect.any(String)]);
  const seats = (await fresh()).find(row => row.title === 'Oak seats');
  const other = await daemon.fy('f1', ['agenda', 'done', seats?.id ?? '', '--reason', 'said elsewhere']);
  expect([other.code, other.out.includes('still waits')]).toEqual([0, false]);
>>>>>>> 38ca39bd9daf9c83897dc78b5b40981c827393f4
});

it('an item that names no task while a plan waits alone goes back once with the line to add; sent again it goes through', async () => {
  const shop = steps(daemon);
  const id = await asked(shop, 'Night lamp');
  await planned(shop, id);
  const back = await add('A lamp for the night', gotIt());
  expect(back.code).not.toBe(0);
  expect(back.out + back.err).toContain(`links: {tasks: [${id}]}`);
  expect((await fresh()).map(row => row.title)).toEqual([]);
  expect((await add('A lamp for the night', gotIt())).code).toBe(0);
});
