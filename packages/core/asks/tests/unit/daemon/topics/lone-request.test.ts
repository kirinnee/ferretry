/**
 * ONE QUESTION FOR ONE DEED, through the one door over the real store: a ferret whose push waits for a yes raises an item beside it. It hears of the Request once,
 * whatever it raises after that, and the same item again always goes through.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { AskId } from '../../../../contract/v2/index.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import {
  besideItemSentence,
  loneRequestSentence,
  saysWhichRequest,
} from '../../../../daemon/lib/topics/lone-request.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, jsonBody, routeDispatcher } from '../routes/support.ts';

const WREN = 'f-wren';
const now = () => '2026-12-30T18:00:00.000Z';
let rig: AsksRig;
let door: ReturnType<typeof routeDispatcher>;
let topics: TopicsService;
beforeEach(async () => {
  rig = await asksRig({ now: now as never });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: now as never },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
  });
  // No topics here: the item stands on none.
  door = routeDispatcher(topicRoutes(topics, undefined, true, undefined, undefined, async () => false));
});
afterEach(async () => await rig.dispose());

const request = async (raiser = 'git-accounts', raiseKey = 'gh-ask:ab1:1', ferret = WREN): Promise<AskId> =>
  (await rig.service().raise(
    raiser,
    {
      kind: 'choice',
      title: 'Push the garden',
      why: 'It goes to everybody.',
      about: { kind: 'ferret', ref: ferret },
      raisedBy: 'daemon',
      options: [{ label: 'Allow once' }, { label: 'No' }],
    } as never,
    { requestId: crypto.randomUUID(), raiseKey } as never,
  )) as AskId;

const item = (title: string, over: Record<string, unknown> = {}) => ({
  title,
  type: 'got-it',
  overview: [{ label: 'You wanted', text: 'The garden for everybody' }],
  now: 'You asked for the garden to be open to everybody this week.\n\nAll the paths are laid and somebody walked them twice, so it can open now.',
  after: 'Then it is open.',
  tabs: 'not-needed',
  ...over,
});
const add = async (title: string, over: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => {
  const sent = await door({
    method: 'POST',
    path: '/v1/agendas',
    query: [],
    headers: agentIn(WREN) as never,
    body: JSON.stringify({ item: item(title, over), ...more }),
  });
  return { status: sent.status, said: JSON.stringify(jsonBody(sent)) };
};
const isTold = ({ status, said }: { status: number; said: string }) =>
  status === 400 && said.includes('stands on no item of yours');

describe('an item raised while a yes of the same ferret waits', () => {
  test('is sent back once with the line to write; the same item again goes through', async () => {
    const waits = await request();
    const first = await add('The garden can open');
    expect([first.status, isTold(first)]).toEqual([400, true]);
    expect(first.said).toContain(`from-request: ${waits}`);
    expect((await add('The garden can open')).status).toBeLessThan(300);
  });

  test('is told once for each Request, not for each item', async () => {
    await request();
    expect(isTold(await add('The garden can open'))).toBe(true);
    expect((await add('The gate wants a new lock')).status).toBeLessThan(300);
    await request('git-accounts', 'gh-ask:ab2:1');
    expect(isTold(await add('The pond has a leak'))).toBe(true);
  });

  test('is not told where it shows the Request itself, or where its ferret said why it is another thing', async () => {
    const waits = await request();
    expect((await add('The garden can open', { tabs: [{ id: 'push', 'from-request': waits }] })).status).toBeLessThan(
      300,
    );
    expect((await add('The gate wants a new lock')).status).toBeLessThan(300);
    await request('git-accounts', 'gh-ask:ab2:1');
    expect(
      (await add('The pond has a leak', {}, { newItem: { reason: 'The pond is another thing.' } })).status,
    ).toBeLessThan(300);
  });

  test('hears nothing of a password, a code or a sign-in, nor of another ferret’s Request', async () => {
    await request('vault', 'vault.input:1');
    await request('accounts', 'accounts.sign-in:1');
    await request('logins', 'logins.login-ended:1');
    await request('git-accounts', 'git-accounts.signed-out:1');
    await request('git-accounts', 'gh-ask:ab3:1', 'f-tal');
    expect((await add('The garden can open')).status).toBeLessThan(300);
  });
});

describe('a Request made while an item of the same ferret waits', () => {
  test('is told with the item, the number and the commands; not once that item shows it', async () => {
    const made = await add('The garden can open');
    const own = /A\d+/u.exec(made.said)?.[0] ?? 'no item';
    const waits = await request();
    const said = await topics.besideItem(WREN, waits);
    expect(said).toContain(`Your item ${own} ("The garden can open") waits for the owner too. Is it about this?`);
    expect(said).toContain(
      `fy agenda show ${own} --yaml > f, add {id: yes, from-request: ${waits}} to its tabs, fy agenda put ${own} --file f.`,
    );
    expect(await topics.besideItem('f-tal', waits)).toBeUndefined();
    await add('The push of the garden', { tabs: [{ id: 'push', 'from-request': waits }] });
    // The one that shows it is not named; the other still is.
    expect(await topics.besideItem(WREN, waits)).toBe(said as string);
  });

  test('says nothing beside no item, nor beside one that shows it or is no item of its own words', async () => {
    const waits = await request();
    expect(await topics.besideItem(WREN, waits)).toBeUndefined();
    expect((await add('The garden can open', { tabs: [{ id: 'push', 'from-request': waits }] })).status).toBeLessThan(
      300,
    );
    expect(await topics.besideItem(WREN, waits)).toBeUndefined();
  });

  test('has no number of a held setting yet: it says when `waiting` finds it, and names the others by number', () => {
    expect(besideItemSentence([], undefined)).toBeUndefined();
    const said = besideItemSentence(
      [
        { ref: 'A12', title: 'x'.repeat(100) },
        { ref: 'A9', title: 'Gate' },
        { ref: 'A8', title: 'Pond' },
      ],
      undefined,
    );
    expect(said).toContain(`("${'x'.repeat(79)}…") waits for the owner too (so do A9, A8).`);
    expect(said).toContain('asked once, in two minutes: the request is made by then: fy agenda show A12');
    expect(said).toContain('add {id: yes, from-request: waiting} to its tabs');
  });
});

test('the sentence names the newest and the others by number, and cuts a long title', () => {
  expect(loneRequestSentence([])).toBeUndefined();
  const one = loneRequestSentence([{ ref: 'A12', title: 'x'.repeat(100) }]) ?? '';
  expect(one).toContain(`("${'x'.repeat(79)}…")`);
  expect(
    loneRequestSentence([
      { ref: 'A12', title: 'Push' },
      { ref: 'A9', title: 'Merge' },
    ]),
  ).toContain('and so does A9');
  expect(
    loneRequestSentence([
      { ref: 'A12', title: 'Push' },
      { ref: 'A9', title: 'Merge' },
      { ref: 'A8', title: 'Watch' },
    ]),
  ).toContain('and so do A9, A8');
  expect(saysWhichRequest({ item: { title: 'from-request: in words only' } } as never)).toBe(false);
});
