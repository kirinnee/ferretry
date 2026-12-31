import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { bootShop, steps } from './support/ddd-steps.ts';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * A PLAN IS SEEN ON AN ITEM OF ITS FERRET, over a real daemon and the real `fy`: until one shows it the owner's list has no row for it, the task's page has its
 * Approve all the same, and an item that closes unanswered takes the question out of sight again, never away.
 */
setDefaultTimeout(120_000);
let daemon: RealDaemon;
/** `f1` is a helper of `f0` here, and has the task all the same. */
let family: RealDaemon;
beforeAll(async () => {
  daemon = await bootShop('');
  family = await bootRealDaemon(
    [
      { id: 'f0', mode: 'auto', folder: 'shop' },
      { id: 'f1', mode: 'auto', folder: 'shop', parent: 'f0' },
    ],
    {},
    { workOn: 'work: on\n' },
  );
  mkdirSync(join(dirname(family.home), 'shop'), { recursive: true });
});
afterAll(async () => {
  await daemon?.dispose();
  await family?.dispose();
});

interface Row {
  readonly id: string;
  readonly title: string;
  readonly state: string;
}
const json = async <T>(path: string, on = daemon): Promise<T> => JSON.parse((await on.call('GET', path)).text) as T;
const list = async (on = daemon): Promise<readonly string[]> =>
  (await json<{ readonly rows: readonly Row[] }>('/v1/agenda/asks?in=me', on)).rows
    .filter(row => row.state === 'open')
    .map(row => row.title);
const itemOf = async (title: string): Promise<string> =>
  (await json<{ readonly rows: readonly Row[] }>('/v1/agenda/asks?in=me')).rows.find(row => row.title === title)?.id ??
  '';

/** `mover`: who triages it and hands the plan in. A helper may not, its lead does. `risk`: one about money is never low. */
const planned = async (wish: string, on = daemon, mover = 'f1', risk = 'low'): Promise<string> => {
  const as = Object.assign(Object.create(on), {
    fy: async (who: string, args: string[]) => await on.fy(who === 'f1' ? mover : who, args),
  }) as RealDaemon;
  const shop = steps(as);
  const made = await shop.ran(
    ...(['owner', 'task', 'new', wish, '--kind', 'feature', '--ask', `Please do this: ${wish}.`] as const),
    ...(['--ask-source', 'the owner', '--assignee', 'f1', '--json'] as const),
  );
  const { id } = (made.json as { task: { id: string } }).task;
  await shop.ran('f1', 'task', 'triage', id, '--kind', 'make', '--size', 'small', '--risk', risk);
  await shop.plan(id);
  return id;
};
/** The parts of an item that asks whether to build it, with the plan of `id` in a tab (`shows`) or only named. */
const asking = (id: string, shows: boolean): readonly string[] => [
  'type: choice',
  'now: "Your guests asked about it last week, so I looked at how the garden works today. It takes them a long way round, and I wrote down what I will change. Nothing is built yet, and all of it stays open meanwhile.\\n\\nPick whether I change the garden."',
  'options: [{label: Build it, detail: "About an hour."}, {label: "No", detail: "All stays as it is."}]',
  'recommended: Build it',
  'why: "It is the smallest change that helps."',
  shows ? `tabs: [{id: plan, from-work: spec, task: ${id}}]` : 'tabs: not-needed',
];
const TELLING = [
  'type: got-it',
  'now: "Your guests asked about it last week, so I looked at how it works today, and I wrote down what I will change."',
  'tabs: not-needed',
];
const show = async (title: string, id: string, who = 'f1', on = daemon, parts: readonly string[] = TELLING) => {
  const file = join(mkdtempSync(join(tmpdir(), 'item-')), 'item.yaml');
  writeFileSync(
    file,
    [
      `title: "${title}"`,
      `newTopic: "${title} topic"`,
      'overview: [{label: "Context", text: "Your shop."}]',
      'after: "I build it after your yes."',
      ...parts,
      `links: {tasks: [${id}]}`,
    ].join('\n'),
  );
  return await on.fy(who, ['agenda', 'add', '--file', file]);
};
const spec = async (id: string) =>
  await json<{ readonly state: string; readonly agenda?: string }>(`/v1/board/tasks/${id}/spec`);

it('no row until an item names the task; then one row, the ferret’s own; its close hides the question and keeps it', async () => {
  const id = await planned('Garden bench');
  expect(await list()).toEqual([]);
  const { agenda, state } = await spec(id);
  // Its lead decides who says yes, and the owner may press all the same.
  expect([state, agenda]).toEqual(['waiting-lead', expect.stringMatching(/^A\d+$/u)]);
  expect(await json(`/v1/agendas/${String(agenda)}`)).toMatchObject({ onItemOnly: true });

  expect((await show('Garden bench', id)).code).toBe(0);
  expect(await list()).toEqual(['Garden bench']);
  const item = await itemOf('Garden bench');
  expect(await json(`/v1/agendas/${String(agenda)}`)).toMatchObject({ on: item });

  const done = await daemon.fy('f1', ['agenda', 'done', item, '--note', 'It is told elsewhere.']);
  expect(done.code === 0 ? 'ok' : done.out + done.err).toBe('ok');
  expect(await list()).toEqual([]);
  expect((await spec(id)).agenda).toBe(agenda);
});

it('its lead says yes itself: work starts, no question is left and the owner was asked nothing', async () => {
  const id = await planned('Bean poles');
  const yes = await daemon.fy('f1', ['task', 'approve', id, '--note', 'Wren read it: it is small and right.']);
  expect(yes.code === 0 ? 'ok' : yes.out + yes.err).toBe('ok');
  expect(await spec(id)).toMatchObject({ state: 'approved' });
  expect(await list()).toEqual([]);
  expect((await daemon.fy('f1', ['task', 'show', id])).out).toContain('Wren read it: it is small and right.');
});

it('one about money is the owner’s: its lead is refused, and reads whom to ask', async () => {
  const id = await planned('Charge the guests', daemon, 'f1', 'medium');
  expect((await spec(id)).state).toBe('waiting-owner');
  const refused = await daemon.fy('f1', ['task', 'approve', id]);
  expect(refused.code).not.toBe(0);
  expect(refused.out + refused.err).toContain('only the owner approves');
  expect((await spec(id)).state).toBe('waiting-owner');
});

it('the owner approves it on the task’s page while no item shows it: the plan has the yes, and no question is left', async () => {
  const id = await planned('Rain barrel');
  expect(await list()).toEqual([]);
  const yes = await daemon.fy('owner', ['task', 'approve', id]);
  expect(yes.code === 0 ? 'ok' : yes.out + yes.err).toBe('ok');
  expect(await spec(id)).toMatchObject({ state: 'approved' });
  expect(await list()).toEqual([]);
});

it('the answer of the command that writes a plan says who says yes, whether the owner sees it now, and what puts it up', async () => {
  const id = await planned('Rose arch');
  const hidden = (await steps(daemon).plan(id)).out;
  expect(hidden).toContain(`You decide who says yes: say yes yourself (fy task approve ${id})`);
  expect(hidden).toContain("Is the choice really the owner's? Then show it to them:");
  expect(hidden).toContain(`links: {tasks: [${id}]}`);
  expect(hidden).toContain('fy agenda put <id> --file f');
  expect((await show('Rose arch', id)).code).toBe(0);
  const item = await itemOf('Rose arch');
  expect((await steps(daemon).plan(id)).out).toContain(`The owner sees it, with Approve, on the item ^${item}`);
});

it('an item that shows the plan and asks "Build it?" too: one Approve is all, and the item goes back to its ferret', async () => {
  const id = await planned('Bird bath');
  const said = await show('Bird bath', id, 'f1', daemon, asking(id, true));
  expect(said.code === 0 ? 'ok' : said.out + said.err).toBe('ok');
  expect(said.out).toContain('asks nothing of its own any more');
  const item = await itemOf('Bird bath');
  const read = async () =>
    await json<{
      readonly action: { readonly type: string };
      readonly waiting: string;
      readonly hung?: readonly { readonly state: string }[];
    }>(`/v1/agendas/${item}`);
  expect(await read()).toMatchObject({ action: { type: 'got-it' }, waiting: 'owner', hung: [{ state: 'open' }] });
  const yes = await daemon.fy('owner', ['task', 'approve', id]);
  expect(yes.code === 0 ? 'ok' : yes.out + yes.err).toBe('ok');
  expect((await spec(id)).state).toBe('approved');
  expect(await read()).toMatchObject({ waiting: 'ferret', hung: [{ state: 'ended' }] });
});

it('an item that only names the task keeps its "Build it?", and both commands say so to the ferret', async () => {
  const id = await planned('Herb bed');
  const said = await show('Herb bed', id, 'f1', daemon, asking(id, false));
  expect(said.code === 0 ? 'ok' : said.out + said.err).toBe('ok');
  expect(said.out).toContain('asks "Build it" of its own beside the Approve of the plan');
  const item = await itemOf('Herb bed');
  expect(await json(`/v1/agendas/${item}`)).toMatchObject({ action: { type: 'choice' } });
  expect((await steps(daemon).plan(id)).out).toContain(
    `on the item ^${item}, and that item asks "Build it" of its own`,
  );
});

it('its ferret has ended and another one took the task over: the plan leaves the old item and stands on the item of the new lead', async () => {
  const id = await planned('Tool shed');
  expect((await show('Tool shed', id)).code).toBe(0);
  const old = await itemOf('Tool shed');
  const hungOn = async (item: string) =>
    (await json<{ readonly hung?: readonly { readonly thing: string }[] }>(`/v1/agendas/${item}`)).hung?.map(
      act => act.thing,
    ) ?? [];
  expect(await hungOn(old)).toEqual([id]);
  const ended = await daemon.fy('f1', ['signal', 'done', 'It is written down.']);
  expect(ended.code === 0 ? 'ok' : ended.out + ended.err).toBe('ok');
  // The end of a ferret is written down a moment after its word: until then its task is nobody else's to take.
  const adopt = async () => await daemon.fy('f2', ['task', 'adopt', id, '--reason', 'its ferret has ended']);
  let taken = await adopt();
  const until = Date.now() + 60_000;
  while (taken.err.includes('has not ended') && Date.now() < until) {
    await Bun.sleep(250);
    taken = await adopt();
  }
  expect(taken.code === 0 ? 'ok' : taken.out + taken.err).toBe('ok');
  expect(await hungOn(old)).toEqual([]);
  const said = await show('Rakes and spades', id, 'f2');
  expect(said.code === 0 ? 'ok' : said.out + said.err).toBe('ok');
  expect(await hungOn(await itemOf('Rakes and spades'))).toEqual([id]);
  expect((await spec(id)).state).toBe('waiting-lead');
});

it('a helper has the task and the owner talks to its lead: the item of the lead shows the plan', async () => {
  const id = await planned('Bird house', family, 'f0');
  expect(await list(family)).toEqual([]);
  expect((await json<{ readonly task: { readonly owner: string } }>(`/v1/board/tasks/${id}`, family)).task.owner).toBe(
    'f1',
  );
  const said = await show('Bird house', id, 'f0', family);
  expect(said.code === 0 ? 'ok' : said.out + said.err).toBe('ok');
  expect(await list(family)).toEqual(['Bird house']);
  const [row] = (await json<{ readonly rows: readonly Row[] }>('/v1/agenda/asks?in=me', family)).rows;
  const read = await json<{ readonly hung?: readonly { readonly thing: string }[] }>(
    `/v1/agendas/${row?.id ?? ''}`,
    family,
  );
  expect(read.hung?.map(act => act.thing)).toEqual([id]);
});
