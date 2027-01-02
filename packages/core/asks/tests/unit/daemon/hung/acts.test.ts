/**
 * AN ACT ON AN ITEM, over the real store: a question of the Board (`board.spec:F12:v4`) stands on the open item of the ferret that shows the spec of F12, and is no
 * row of its own anywhere. Its key, its version and its answer are what they always were.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { type AskId, type HungAct, hungThingOf, shownNoMore } from '../../../../contract/v2/index.ts';
import { planLone, planShowing, settleHung } from '../../../../daemon/lib/hung/statements.ts';
import { wasPreparedOnOlder } from '../../../../../kernel/tests/support/older-sqlite-guard.ts';
import { outerNamesInOrderBy } from '../../../support/daemon/outer-names.ts';
import { AsksSummaryDb } from '../../../../daemon/adapters/store/summary-db.ts';
import { AsksRetentionDb } from '../../../../daemon/adapters/store/retention-db.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const WREN = 'f-wren';
const DAY = 24 * 60 * 60 * 1_000;
let rig: AsksRig;
let topics: TopicsService;
let clock = Date.parse('2026-12-28T20:00:00.000Z');
const now = (): Instant => new Date(clock).toISOString() as Instant;
const topicsOf = (): TopicsService =>
  new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now },
    publish: { changed: payload => rig.service().changed(payload) },
    activity: () => 'unavailable',
  });
beforeEach(async () => {
  clock = Date.parse('2026-12-28T20:00:00.000Z');
  rig = await asksRig({ now });
  topics = topicsOf();
});
afterEach(async () => await rig.dispose());
const meta = (by?: string) => ({ requestId: crypto.randomUUID(), ...(by === undefined ? {} : { by }) });

/** The yes to version `v` of the spec of `task`, as the Board asks for it. */
const ask = async (
  task: string,
  v = 1,
  ferret: string | null = WREN,
  raiseKey = `board.spec:${task}:v${String(v)}`,
  more: object = {},
) =>
  await topics.raiseAgenda(
    'board',
    {
      agenda: {
        title: `Approve the spec: ${task}`,
        premise: 'The search starts after three letters.',
        context: '',
        whereWeAre: 'Nothing is built yet.',
        rounds: [
          {
            action: {
              type: 'choice',
              options: [
                { id: 'approve', label: 'Approve' },
                { id: 'change', label: 'Change it' },
                { id: 'not-now', label: 'Not now' },
              ],
              recommended: 'approve',
              why: 'Approve only if it is what you want.',
            },
            after: 'Work starts.',
          },
        ],
        links: { tasks: [task], artifacts: [] },
      },
      urgency: 1,
    },
    { requestId: crypto.randomUUID(), raiseKey, ...more },
    ferret ?? undefined,
  );
const item = (tasks: readonly string[], over: Record<string, unknown> = {}) => ({
  title: 'The search is slow',
  type: 'got-it',
  overview: [{ label: 'You wanted', text: 'A quick search on the shop page' }],
  now: 'The cause is found: it asks the server for every letter.\n\nRead each spec and approve it.',
  after: 'Then it is built.',
  tabs: tasks.map(task => ({ id: task.toLowerCase(), 'from-work': 'spec', task })),
  ...over,
});
const write = async (tasks: readonly string[], over: Record<string, unknown> = {}, by = WREN): Promise<AskId> =>
  (await topics.createItem('asks', { item: item(tasks, over) } as never, meta(by), { near: false, topicsOff: true }))
    .id;
const rewrite = async (id: AskId, tasks: readonly string[], over: Record<string, unknown> = {}, by = WREN) =>
  await topics.replaceItem(
    'asks',
    id,
    {
      etag: (await topics.readAgenda(id, { existing: false }))?.etag,
      item: item(tasks, { now: `Written at ${now()}.\n\nRead each spec and approve it.`, ...over }),
    } as never,
    meta(by),
  );
const reply = async (id: AskId, body: object, by = 'device:phone') =>
  await topics.answerAgenda(
    'asks',
    id,
    { etag: (await topics.readAgenda(id, { existing: false }))?.etag, reply: body } as never,
    meta(by),
  );
const approve = async (id: AskId, by?: string) => await reply(id, { type: 'choice', choice: 'approve' }, by);
const words = async (id: AskId, text: string) => await reply(id, { type: 'words', text });
const acts = async (id: AskId) => (await topics.readAgenda(id, { existing: false }))?.hung ?? [];
const states = async (id: AskId) => (await acts(id)).map(act => [act.thing, act.version, act.state]);
/** Every list a person's rows come from. */
const inbox = async () => (await rig.service().find('agenda', { in: 'me' })).rows.map(row => row.id);
const row = async (id: AskId) =>
  (await rig.service().find('agenda', { state: ['open', 'answered'] })).rows.find(each => each.id === id);
const refusal = async (work: Promise<unknown>) =>
  await work.then(
    () => undefined,
    (error: unknown) => error as { code?: string; message: string },
  );

describe('which question is an act, and whose word that is', () => {
  test('only its raiser and its key say it', () => {
    expect(hungThingOf({ raiser: 'board', raiseKey: 'board.spec:F12:v4' })).toEqual({
      kind: 'spec',
      thing: 'F12',
      version: 4,
    });
    expect(hungThingOf({ raiser: 'board', raiseKey: 'board.spec:F12:v4:after-A7' })?.version).toBe(4);
    expect(hungThingOf({ raiser: 'board', raiseKey: 'board.design:F3:v1' })?.kind).toBe('design');
    for (const [raiser, raiseKey] of [
      [WREN, 'board.spec:F12:v4'],
      ['board', 'board.spec:F12'],
      ['board', 'board.autonomy:T1'],
      ['board', null],
    ] as const)
      expect(hungThingOf({ raiser, raiseKey })).toBeUndefined();
  });
  test('a question that is no yes to a thing never stands on an item: it is a row of its own, in its ferret’s list', async () => {
    const shows = await write(['F1']);
    const question = await ask('F1', 1, WREN, 'board.unreviewed:F1:v1');
    expect(await acts(shows)).toEqual([]);
    const list = await rig.service().find('agenda', { in: `ferret:${WREN}`, state: ['open'] });
    expect(list.rows.map(each => each.id).sort()).toEqual([shows, question].sort());
  });
  test('the item of another ferret that names the task gets no button', async () => {
    const other = await write(['F1'], {}, 'f-finch');
    const question = await ask('F1');
    expect(await acts(other)).toEqual([]);
    expect(await inbox()).toEqual(expect.arrayContaining([other, question]));
  });
  test('with no ferret named it is a row of its own, as before', async () => {
    const host = await write(['F1']);
    const question = await ask('F1', 1, null);
    expect(await inbox()).toEqual(expect.arrayContaining([host, question]));
  });
});

describe('one question for one plan: an item that is about the task has its yes, also without a tab for it', () => {
  const plain = { tabs: 'not-needed' };
  const linked = (...tasks: string[]) => ({ ...plain, links: { tasks } });
  const named = (now: string) => ({ ...plain, now });
  const tabsOf = async (id: AskId) =>
    (await topics.readAgenda(id, { existing: false }))?.page?.tabs.map(tab =>
      'fromWork' in tab ? `${tab.fromWork} ${tab.task}` : tab.id,
    );

  test('it links the task: one row, whichever came first, with the text beside the button; what the ferret wrote stays as it is', async () => {
    const before = await write([], linked('F1'));
    const first = await ask('F1');
    const second = await ask('F2');
    const after = await write([], linked('F2'));
    expect(await inbox()).toEqual(expect.arrayContaining([before, after]));
    expect((await inbox()).length).toBe(2);
    for (const [host, question, task] of [
      [before, first, 'F1'],
      [after, second, 'F2'],
    ] as const) {
      expect((await acts(host)).map(act => act.id)).toEqual([question]);
      expect(await tabsOf(host)).toEqual([`spec ${task}`]);
      // Written with no tabs, it has one now: a page that is told to leave them out would never open it.
      expect((await topics.readAgenda(host, { existing: false }))?.page?.leftOut).toEqual([]);
    }
    const stored = await rig
      .db()
      .read<{ body: string }>('SELECT body_json AS body FROM ask_objects WHERE ask_id = ?', [Number(before.slice(1))]);
    expect(stored.ok && stored.value[0]?.body.includes('fromWork')).toBe(false);
    await approve(first);
    expect(await states(before)).toEqual([['F1', 1, 'ended']]);
    // A tab of its own that has the name already keeps it.
    const words = await write([], { ...linked('F3'), tabs: [{ id: 'spec-f3', title: 'Mine', body: 'My words.' }] });
    await ask('F3');
    const tabs = (await topics.readAgenda(words, { existing: false }))?.page?.tabs ?? [];
    expect(tabs.map(tab => tab.id)).toEqual(['spec-f3', 'spec-f3-yes']);
  });
  test('its words name the one task: the same; a word in passing is no home for a yes', async () => {
    const host = await write(
      [],
      named('You asked for a quick search. The plan of &F12 is written and waits.\n\nRead it.'),
    );
    const question = await ask('F12');
    expect((await acts(host)).map(act => act.id)).toEqual([question]);
    for (const now of [
      'Two things run now. &F3 is done, and next comes &F4.\n\nNothing for you.',
      'The task &F34 is another one than you think of here.\n\nNothing for you.',
      'F3 is named without its sign, so it may be anything.\n\nNothing for you.',
    ])
      expect(await acts(await write([], named(now)))).toEqual([]);
    const alone = await ask('F3');
    expect(await inbox()).toContain(alone);
    // A longer number, or a task of another kind, is a second task as well.
    for (const other of ['F55', 'B7', 'I8', 'C9']) {
      const both = await write([], named(`The plan of &F5 is written, and &${other} comes next.\n\nRead it.`));
      const waits = await ask('F5', Number(other.slice(1)));
      expect(await acts(both)).toEqual([]);
      expect(await inbox()).toContain(waits);
    }
    // It links another task: that one it is about, whatever its words name.
    expect(
      await acts(await write([], { ...linked('F9'), now: 'It goes the way of &F3.\n\nNothing for you.' })),
    ).toEqual([]);
  });
  test('another ferret, or an item without a page, never has it', async () => {
    const other = await write([], linked('F1'), 'f-finch');
    const words = await write([], named('The plan of &F1 is written and waits.\n\nRead it.'), 'f-finch');
    const question = await ask('F1');
    expect([await acts(other), await acts(words)]).toEqual([[], []]);
    expect(await inbox()).toContain(question);
  });
  test('of several the one with the tab has it, then the one about the fewest tasks, then the newest', async () => {
    const tab = await write(['F1']);
    await write([], linked('F1'));
    await ask('F1');
    expect((await acts(tab)).length).toBe(1);
    const one = await write([], linked('F2'));
    await write([], linked('F2', 'F3', 'F4'));
    await ask('F2');
    expect((await acts(one)).length).toBe(1);
    await write([], linked('F5'));
    const newest = await write([], linked('F5'));
    await ask('F5');
    expect((await acts(newest)).length).toBe(1);
  });
  test('an item with options of its own: a press on one answers only that one, both ways', async () => {
    const own = {
      ...linked('F1'),
      type: 'choice',
      options: [
        { label: 'Build it', detail: 'It starts.' },
        { label: 'No', detail: 'Nothing changes.' },
      ],
      recommended: 'Build it',
      why: 'It is what you asked for.',
    };
    const host = await write([], own);
    const question = await ask('F1');
    await approve(question);
    expect((await topics.readAgenda(host, { existing: false }))?.state).toBe('open');
    expect(await inbox()).toContain(host);
    const second = await write([], { ...own, links: { tasks: ['F2'] } });
    const waits = await ask('F2');
    const choice = (await topics.readAgenda(second, { existing: false }))?.action as { options: { id: string }[] };
    await reply(second, { type: 'choice', choice: choice.options[0]?.id });
    expect((await topics.readAgenda(waits, { existing: false }))?.state).toBe('open');
    // A choice on the item is an answer to it like words are: the item sleeps, so the clock of the Board counts the yes on it as not seen.
    expect((await topics.readAgenda(waits, { existing: false }))?.on).toBe(second);
    expect((await topics.readAgenda(second, { existing: false }))?.waiting).toBe('ferret');
    await approve(waits);
  });
  test('a ferret above the leading one has it when the leading one shows it nowhere; its own item goes first; nobody else ever', async () => {
    const JAY = 'f-jay';
    const above = await write([], linked('F1'), JAY);
    await write([], linked('F1'), 'f-finch');
    const question = await ask('F1', 1, WREN, undefined, { alsoOn: [JAY] });
    expect((await acts(above)).map(act => act.id)).toEqual([question]);
    expect(await inbox()).not.toContain(question);
    // Written again it still has it, and its press counts.
    await rewrite(above, [], linked('F1'), JAY);
    expect((await acts(above))[0]?.state).toBe('open');
    await approve(question);
    expect(await states(above)).toEqual([['F1', 1, 'ended']]);

    const theirs = await write([], linked('F2'), JAY);
    const own = await write([], linked('F2'));
    const second = await ask('F2', 1, WREN, undefined, { alsoOn: [JAY] });
    expect((await acts(own)).map(act => act.id)).toEqual([second]);
    expect(await acts(theirs)).toEqual([]);
  });
  test('a question for an item only: in no list while it stands on none, there when it does, hidden again and never lost', async () => {
    const question = await ask('F1', 1, WREN, undefined, { onItemOnly: true });
    const read = async () => await topics.readAgenda(question, { existing: false });
    const key = async () => (await rig.service().find('board', { key: 'board.spec:F1:v1' })).rows.map(each => each.id);
    const chat = async () =>
      (await rig.service().find('agenda', { in: `ferret:${WREN}`, state: ['open'] })).rows.map(each => each.id);
    expect([await inbox(), await chat()]).toEqual([[], []]);
    expect(await key()).toEqual([question]);
    expect(await read()).toMatchObject({ state: 'open', onItemOnly: true });
    expect((await read())?.on).toBeUndefined();
    const host = await write([], linked('F1'));
    expect([await inbox(), (await read())?.on]).toEqual([[host], host]);
    await rewrite(host, [], linked('F9'));
    expect([await inbox(), (await read())?.on]).toEqual([[host], undefined]);
    // It is answered where the task's page shows it, and is history like any other then.
    await approve(question);
    expect(await read()).toMatchObject({ closedAs: 'answered' });
    expect(
      (await rig.service().find('agenda', { state: ['answered', 'dismissed', 'open'] })).rows.map(each => each.id),
    ).toContain(question);
  });
  test('both were there before the update: the next look puts the question on the item, once', async () => {
    const host = await write([], linked('F1'));
    const question = await ask('F1');
    // As an older program left it: the offer, and nothing that says where it stands.
    await rig.db().mutate({
      request: { caller: 'old', requestId: 'old-2', digest: 'x', result: '{}' },
      statements: [
        {
          sql: "DELETE FROM raise_keys WHERE raiser IN ('#on', '#holds') AND ask_id IN (?1, ?2)",
          params: [Number(host.slice(1)), Number(question.slice(1))],
        },
      ],
    });
    expect(await inbox()).toEqual(expect.arrayContaining([host, question]));
    await rig.service().sweepActs();
    expect(await inbox()).toEqual([host]);
    expect((await acts(host)).map(act => act.id)).toEqual([question]);
  });
  test('what waits on no item of a ferret: the newest, only its own, and nothing once it stands on one', async () => {
    expect(await topics.loneYes(WREN)).toBeUndefined();
    await ask('F1');
    await ask('F2', 1, WREN, 'board.design:F2:v1');
    await ask('F3', 1, 'f-finch', undefined, { alsoOn: [WREN] });
    expect(await topics.loneYes(WREN)).toEqual({ kind: 'design', thing: 'F2' });
    await write([], linked('F2'));
    expect(await topics.loneYes(WREN)).toEqual({ kind: 'spec', thing: 'F1' });
    await write([], linked('F1'));
    expect(await topics.loneYes(WREN)).toBeUndefined();
  });
  test('another ferret leads the task now: the question goes over to its item, and no door opens for anybody else', async () => {
    const [JAY, KEY] = ['f-jay', 'board.spec:F1:v1'];
    const leads = async (ferret: string, alsoOn?: readonly string[]) =>
      await rig.service().leadsNow('board', KEY, { ferret, ...(alsoOn === undefined ? {} : { alsoOn }) });
    const [old, theirs] = [await write([], linked('F1')), await write([], linked('F1'), JAY)];
    const question = await ask('F1');
    // Put off on the old item: under a new lead it is asked again.
    await words(old, 'Which letters?');
    expect(await leads(JAY)).toBe(true);
    expect([await acts(old), (await acts(theirs)).map(act => [act.id, act.state])]).toEqual([[], [[question, 'open']]]);
    expect((await topics.readAgenda(question, { existing: false }))?.on).toBe(theirs);
    // Said again it is nothing, also when the clock that puts an item with its task names somebody else meanwhile.
    await rig.db().mutate({
      request: { caller: 'asks', requestId: 'whose-1', digest: 'x', result: '{}' },
      statements: [{ sql: 'UPDATE asks SET about_ref = ? WHERE id = ?', params: ['f-owl', Number(question.slice(1))] }],
    });
    // And back, with the one above beside it: that item keeps it while the lead has none.
    expect(await leads(JAY)).toBe(false);
    expect(await leads('f-finch', [JAY])).toBe(true);
    expect((await acts(theirs)).map(act => act.id)).toEqual([question]);
    // Nobody of them has an item: it stands alone, and goes onto the next one the new lead writes.
    expect(await leads('f-owl')).toBe(true);
    expect(await inbox()).toContain(question);
    const next = await write([], linked('F1'), 'f-owl');
    expect((await acts(next)).map(act => act.id)).toEqual([question]);
    // One that is over, one nobody raised, and one that is the yes to nothing stay as they are.
    await approve(question);
    expect(await leads(JAY)).toBe(false);
    expect(await rig.service().leadsNow('board', 'board.spec:F404:v1', { ferret: JAY })).toBe(false);
    expect(await states(next)).toEqual([['F1', 1, 'ended']]);
  });
  test('another ferret leads it in the very moment the owner answers: the answer stays on the item it was given on', async () => {
    const host = await write([], linked('F1'));
    const question = await ask('F1');
    const store = rig.store();
    const commit = store.commit.bind(store);
    let answered = false;
    store.commit = async mutation => {
      if (!answered) {
        answered = true;
        await approve(question);
      }
      return await commit(mutation);
    };
    expect(await rig.service().leadsNow('board', 'board.spec:F1:v1', { ferret: 'f-jay' })).toBe(false);
    expect(answered).toBe(true);
    expect(await states(host)).toEqual([['F1', 1, 'ended']]);
  });
  test('seen on an item only stays so under another lead', async () => {
    const question = await ask('F1', 1, WREN, undefined, { onItemOnly: true });
    await rig.service().leadsNow('board', 'board.spec:F1:v1', { ferret: 'f-jay' });
    expect(await inbox()).toEqual([]);
    const host = await write([], linked('F1'), 'f-jay');
    expect((await acts(host)).map(act => act.id)).toEqual([question]);
  });
  test('answered, or put off, in the moment the plan comes: the yes is never lost', async () => {
    const answered = await write([], linked('F1'));
    await reply(answered, { type: 'got-it' });
    const alone = await ask('F1');
    expect(await inbox()).toContain(alone);
    const later = await write([], linked('F2'));
    const hung = await ask('F2');
    await reply(later, { type: 'words', text: 'Not this way.' });
    expect((await topics.readAgenda(hung, { existing: false }))?.state).toBe('open');
    expect((await states(later))[0]?.[2], 'words take no button away').toBe('open');
    await approve(hung);
  });
});

describe('three specs on one item', () => {
  test('one row in every list, whichever came first; each has its own key, version and answer', async () => {
    const first = await ask('F1');
    expect(await inbox()).toEqual([first]);
    const host = await write(['F1', 'F2', 'F3']);
    const second = await ask('F2');
    const third = await ask('F3', 4);
    expect(await inbox()).toEqual([host]);
    expect((await row(host))?.acts).toBe(3);
    expect((await row(host))?.gotIt).toBeUndefined();
    expect(await states(host)).toEqual([
      ['F1', 1, 'open'],
      ['F2', 1, 'open'],
      ['F3', 4, 'open'],
    ]);
    const counted = await new AsksSummaryDb(rig.store()).count(now());
    expect(counted.reduce((sum, each) => sum + each.n, 0)).toBe(1);
    // Its raiser finds it by its key, and it says where it stands.
    expect((await rig.service().find('board', { key: 'board.spec:F2:v1' as never })).rows.map(each => each.id)).toEqual(
      [second],
    );
    expect((await topics.readAgenda(second, { existing: false }))?.on).toBe(host);

    await approve(second);
    expect(await states(host)).toEqual([
      ['F1', 1, 'open'],
      ['F3', 4, 'open'],
      ['F2', 1, 'ended'],
    ]);
    const feed = await rig.service().view('board').answers({});
    expect(feed.rows.map(each => [each.raiseKey, each.answer.choice])).toEqual([['board.spec:F2:v1', 'approve']]);
    expect((await row(host))?.waiting).toBe('owner');
    // An open page of the item hears of a press on one of its acts.
    rig.published.changed.length = 0;
    await reply(third, { type: 'choice', choice: 'change', text: 'Smaller, please' });
    expect(rig.published.changed.map(each => each.ask).sort()).toEqual([host, third].sort());
    await approve(first);
    // The last one is over and the item asks nothing else: it is its ferret's turn.
    expect((await row(host))?.waiting).toBe('ferret');
    expect(await inbox()).toEqual([]);
    expect((await acts(host)).map(act => act.ended)).toEqual([
      { said: 'yes', words: 'Approve', at: now(), by: 'device:phone' },
      { said: 'yes', words: 'Approve', at: now(), by: 'device:phone' },
      { said: 'other', words: 'Change it: Smaller, please', at: now(), by: 'device:phone' },
    ]);
  });
  test('a device hears that a row left its list, and that it came back', async () => {
    const question = await ask('F1');
    const { version } = await rig.service().find('agenda', { in: 'me' });
    const host = await write(['F1']);
    const delta = await rig.service().find('agenda', { in: 'me', since: version });
    expect([delta.gone, delta.rows.map(each => each.id)]).toEqual([[question], [host]]);
    await rig.service().close('asks', host, { reason: 'withdrawn' }, meta(WREN));
    const back = await rig.service().find('agenda', { in: 'me', since: delta.version });
    expect(back.rows.filter(each => each.state === 'open').map(each => each.id)).toEqual([question]);
  });
  test('its own question is answered and its ferret closes it: the yes stands alone at once, with its button', async () => {
    const host = await write(['F1'], {
      type: 'choice',
      options: [{ label: 'Dark' }, { label: 'Light' }],
      recommended: 'Dark',
      why: 'As the door.',
    });
    const question = await ask('F1');
    const action = (await topics.readAgenda(host, { existing: false }))?.action;
    const dark = action?.type === 'choice' ? action.options[0] : undefined;
    await reply(host, { type: 'choice', choice: dark?.id });
    // It is its ferret's turn: until it says a word the yes rests there.
    expect([await inbox(), (await row(host))?.state]).toEqual([[], 'answered']);
    rig.published.changed.length = 0;
    await rig.service().close('asks', host, { reason: 'withdrawn' }, meta(WREN));
    expect(await inbox()).toEqual([question]);
    expect(rig.published.changed.map(each => each.ask)).toContain(question);
    // What he answered stays as it was, and closing it again does nothing.
    expect((await row(host))?.state).toBe('answered');
    await rig.service().close('asks', host, { reason: 'withdrawn' }, meta(WREN));
    await approve(question);
    expect(await inbox()).toEqual([]);
  });
  test('its ferret says what came out: a pressed yes is an answer, an item nobody pressed on was not answered', async () => {
    const finish = async (host: AskId) => {
      await topics.finishAgenda(host, 'The footer is dark now.', meta(WREN) as never);
      return (await topics.readAgenda(host, { existing: false }))?.agenda.whereWeAre;
    };
    const pressed = await write(['F1']);
    await approve(await ask('F1'));
    expect(await finish(pressed)).toBe('Finished: The footer is dark now.');
    const silent = await write(['F2']);
    await ask('F2');
    expect(await finish(silent)).toStartWith('You did not answer this: ');
  });
  test('its ferret closes an item: which yeses nobody sees now, and which another item shows', async () => {
    const host = await write(['F1', 'F2', 'F3']);
    await ask('F1');
    await ask('F2');
    await approve(await ask('F3'));
    const waited = await rig.service().waitsOn(host);
    expect(waited.map(act => act.thing)).toEqual(['F1', 'F2']);
    expect(await rig.service().onNoItem(waited)).toEqual([]);
    await write(['F2']);
    await rig.service().close('asks', host, { reason: 'withdrawn' }, meta(WREN));
    const [lost, ...more] = await rig.service().onNoItem(waited);
    expect([lost?.thing, more]).toEqual(['F1', []]);
    expect(shownNoMore(lost as HungAct)).toStartWith(
      'the spec of &F1 has no yes yet, and no open item of yours shows it to the owner now.',
    );
    expect(await rig.service().waitsOn('A999' as AskId)).toEqual([]);
  });
  test('an item with its own question goes on waiting for the person when the last act is over', async () => {
    const host = await write(['F1'], {
      type: 'choice',
      options: [{ label: 'Red' }, { label: 'Blue' }],
      recommended: 'Red',
      why: 'It is seen from far away.',
    });
    await approve(await ask('F1'));
    expect(await inbox()).toEqual([host]);
  });
});

describe('the item goes, or shows it no longer: the question stands alone at once', () => {
  test('withdrawn by its ferret, or not needed any more', async () => {
    for (const how of ['ferret', 'person'] as const) {
      const host = await write(['F1']);
      const question = await ask('F1', how === 'ferret' ? 1 : 2);
      expect(await inbox()).toEqual([host]);
      await rig
        .service()
        .close(
          'asks',
          host,
          { reason: how === 'ferret' ? 'withdrawn' : 'dismissed' },
          meta(how === 'ferret' ? WREN : 'host'),
        );
      expect(await inbox()).toEqual([question]);
      expect((await topics.readAgenda(question, { existing: false }))?.on).toBeUndefined();
      await approve(question);
      expect(await inbox()).toEqual([]);
    }
  });
  test('its ferret takes the thing off the item, in that same write', async () => {
    const host = await write(['F1', 'F2']);
    const [one, two] = [await ask('F1'), await ask('F2')];
    await rewrite(host, ['F2']);
    expect((await inbox()).sort()).toEqual([one, host].sort());
    expect(await states(host)).toEqual([['F2', 1, 'open']]);
    // Shown again: on the item again.
    await rewrite(host, ['F1', 'F2']);
    expect(await inbox()).toEqual([host]);
    expect((await acts(host)).map(act => act.id)).toEqual([one, two]);
  });
  test('another open item of the ferret shows it too: it moves there, never to nowhere', async () => {
    const old = await write(['F1']);
    const next = await write(['F1'], { title: 'The same from another side' });
    const question = await ask('F1');
    expect((await topics.readAgenda(question, { existing: false }))?.on).toBe(next);
    await rig.service().close('asks', next, { reason: 'withdrawn' }, meta(WREN));
    expect((await topics.readAgenda(question, { existing: false }))?.on).toBe(old);
    expect(await inbox()).toEqual([old]);
  });
  test('a new version takes the place of the old one, whose line stays as history', async () => {
    const host = await write(['F1', 'F2']);
    const first = await ask('F1');
    await approve(await ask('F2'));
    await rig.service().close('board', first, { reason: 'superseded' }, meta());
    await ask('F1', 2);
    expect(await states(host)).toEqual([
      ['F1', 2, 'open'],
      ['F1', 1, 'ended'],
      ['F2', 1, 'ended'],
    ]);
    expect((await acts(host))[1]?.ended).toEqual({ said: 'other', words: '', at: now() });
  });
  test('a yes given on the task’s own page ends its question here as a yes, and one taken back does not', async () => {
    const host = await write(['F1', 'F2']);
    await rig.service().close('board', await ask('F1'), { reason: 'approved' }, meta());
    await rig.service().close('board', await ask('F2'), { reason: 'withdrawn' }, meta());
    expect((await acts(host)).map(act => [act.thing, act.ended])).toEqual([
      ['F1', { said: 'yes', words: '', at: now() }],
      ['F2', { said: 'other', words: '', at: now() }],
    ]);
  });
  test('two versions wait at once, for the board fell between the two: the item has the newer, the older is not hidden behind it', async () => {
    const host = await write(['F1']);
    const first = await ask('F1');
    const second = await ask('F1', 2);
    expect(await states(host)).toEqual([['F1', 2, 'open']]);
    expect((await inbox()).sort()).toEqual([first, host].sort());
    expect((await topics.readAgenda(second, { existing: false }))?.on).toBe(host);
    await rig.service().close('board', first, { reason: 'superseded' }, meta());
    expect(await inbox()).toEqual([host]);
  });
  test('what an older program did to the item is put right at the next look', async () => {
    const host = await write(['F1']);
    const question = await ask('F1');
    // An older program knows nothing of acts: it closes the item and leaves the rows.
    await rig.db().mutate({
      request: { caller: 'old', requestId: 'old-1', digest: 'x', result: '{}' },
      statements: [{ sql: "UPDATE asks SET state = 'dismissed' WHERE id = ?", params: [Number(host.slice(1))] }],
    });
    // Seen at once, before any sweep: a question is never hidden behind an item that is gone.
    expect(await inbox()).toEqual([question]);
    expect(await rig.service().sweepActs()).toBe(1);
    expect(await inbox()).toEqual([question]);
    expect((await topics.readAgenda(question, { existing: false }))?.on).toBeUndefined();
    expect(await rig.service().sweepActs()).toBe(0);
  });
});

describe('the way back: the program before this one works on the same store', () => {
  /** What that program does to an ask, which knows nothing of acts: the state alone. */
  const before = async (id: AskId, state: string) =>
    await rig.db().mutate({
      request: { caller: 'old', requestId: crypto.randomUUID(), digest: 'x', result: '{}' },
      statements: [
        {
          sql: "UPDATE asks SET state = ?, closed_at = ?, answered_by = 'device:phone', answer_json = ? WHERE id = ?",
          params: [
            state,
            now(),
            JSON.stringify({ effect: 'choose', choice: 'approve', version: 1 }),
            Number(id.slice(1)),
          ],
        },
      ],
      changes: [{ entity: 'ask', id, tombstone: false }],
    });
  test('it shows the question alone; answered there, it is not open here afterwards, and the item goes back to its ferret', async () => {
    const host = await write(['F1']);
    const question = await ask('F1');
    // Its lists read this and no more.
    const seen = await rig
      .db()
      .read<{ id: number }>(
        "SELECT id FROM asks WHERE state = 'open' AND kind <> 'topic' AND waiting = 'owner' ORDER BY id",
      );
    expect(seen.ok ? seen.value.map(each => `A${each.id}`) : seen.error).toEqual([host, question]);
    await before(question, 'answered');
    expect(await inbox()).toEqual([host]);
    await rig.service().sweepActs();
    expect(await inbox()).toEqual([]);
    expect(await states(host)).toEqual([['F1', 1, 'ended']]);
    expect((await row(host))?.waiting).toBe('ferret');
  });
});

describe('the person writes to the item instead of pressing', () => {
  test('every Approve on it stays and is taken, and no row jumps out', async () => {
    const host = await write(['F1', 'F2', 'F3']);
    const asked = [await ask('F1'), await ask('F2'), await ask('F3')];
    await words(host, 'yes, do it all');
    expect(await inbox()).toEqual([]);
    expect((await acts(host)).map(act => act.state)).toEqual(['open', 'open', 'open']);
    // Its ferret hears his words, and nothing about a button.
    const told = await rig
      .db()
      .read<{ payload: string }>("SELECT payload FROM outbox WHERE kind = 'deliver' ORDER BY rowid DESC LIMIT 1");
    expect(told.ok ? told.value[0]?.payload : told.error).toContain('yes, do it all');
    expect(told.ok ? told.value[0]?.payload : told.error).not.toContain('pressed no button');
    await approve(asked[2] as AskId);
    expect((await states(host)).filter(([, , state]) => state === 'open')).toHaveLength(2);
    // Its ferret says no more of F2: it stands alone, and can be pressed there too.
    await rewrite(host, ['F1', 'F3'], { now: 'Please press Approve above.' });
    expect((await states(host))[0]).toEqual(['F1', 1, 'open']);
    expect((await inbox()).sort()).toEqual([asked[1] as AskId, host].sort());
    const alone = async () => await topics.readAgenda(asked[1] as AskId, { existing: false });
    expect((await alone())?.on).toBeUndefined();
    await approve(asked[1] as AskId);
    expect((await alone())?.state).toBe('answered');
    await approve(asked[0] as AskId);
  });
  test('a No is taken after his words too', async () => {
    const host = await write(['F1']);
    const question = await ask('F1');
    await words(host, 'not like this');
    await rig.service().close('asks', question, { reason: 'dismissed' }, meta('device:phone'));
    expect(await states(host)).toEqual([['F1', 1, 'ended']]);
  });
  test('its ferret never came back: after a day the question stands alone, and is never lost', async () => {
    const host = await write(['F1']);
    const question = await ask('F1');
    await words(host, 'hm');
    clock += DAY - 1_000;
    expect(await rig.service().sweepActs()).toBe(0);
    // A restart in the middle counts on: the day is counted from the stored moment of the answer.
    await rig.restart();
    topics = topicsOf();
    clock += 2_000;
    expect(await rig.service().sweepActs()).toBe(1);
    expect(await inbox()).toEqual([question]);
    await approve(question);
    expect(await inbox()).toEqual([]);
  });
  test('the item is put into the archive: its question is not', async () => {
    const host = await write(['F1']);
    const question = await ask('F1');
    await words(host, 'hm');
    expect((await new AsksRetentionDb(rig.store()).archive({ id: host })).result).toBe('archived');
    expect(await inbox()).toEqual([question]);
  });
});

describe('Later, a Got it, and who may', () => {
  test('a person puts the item on Later: its question sleeps and wakes with it; a new one wakes it', async () => {
    const host = await write(['F1', 'F2']);
    await ask('F1');
    await reply(host, { type: 'later', until: new Date(clock + DAY).toISOString() });
    expect(await inbox()).toEqual([]);
    await ask('F2');
    expect(await inbox()).toEqual([host]);
  });
  test('a lead cannot put its helper’s item on Later: it would hide the question for the person', async () => {
    rig.leads.set(WREN, 'f-lead');
    const host = await write(['F1']);
    await ask('F1');
    expect(await refusal(reply(host, { type: 'later' }, 'f-lead'))).toMatchObject({ code: 'invalid' });
    expect(await inbox()).toEqual([host]);
  });
  test('a lead cannot press an act by words to the item: its own right to answer the question stays what it was', async () => {
    rig.leads.set(WREN, 'f-lead');
    const host = await write(['F1']);
    const question = await ask('F1');
    expect(await refusal(approve(question, 'f-lead'))).toBeDefined();
    expect(await refusal(approve(question, WREN))).toBeDefined();
    expect(await states(host)).toEqual([['F1', 1, 'open']]);
  });
  test('a Got it does not put away an item a yes waits on; words beside it do go to the ferret', async () => {
    const host = await write(['F1']);
    await ask('F1');
    expect(await refusal(reply(host, { type: 'got-it' }))).toMatchObject({ code: 'acts_wait' });
    await reply(host, { type: 'got-it', text: 'later this week' });
    expect((await acts(host))[0]?.state).toBe('open');
  });
  test('it is not answered in a chat outside the app', async () => {
    const host = await write(['F1']);
    const read = async () => (await topics.readAgenda(host, { existing: false, inChat: true }))?.answeredInChat;
    expect(await read()).toBe(true);
    await ask('F1');
    expect(await read()).toBe(false);
  });
});

test.skipIf((process.env.FY_OLDER_SQLITE ?? '') === '')(
  'what runs behind a write of the program itself went through an older SQLite, as on a Mac',
  async () => {
    await ask('F1');
    expect(settleHung(1, []).filter(({ sql }) => !wasPreparedOnOlder(sql))).toEqual([]);
  },
);

test('no inner query sorts by a name of the query around it: the SQLite of macOS does not find it there, and the whole write is lost', () => {
  const sent = [...settleHung(1, [2]), ...settleHung(1, [], true), planShowing('f-wren/spec/F1'), planLone(WREN)];
  expect(sent.flatMap(({ sql }) => outerNamesInOrderBy(sql))).toEqual([]);
});

test.each([
  ['f.k IN (SELECT 3) DESC', ['f']],
  ['f.k = i.owner DESC', ['f']],
  ['i.id DESC', []],
  ['?1 IN (SELECT b.x FROM b WHERE b.y = i.id) DESC, i.id', []],
])('what an inner query may sort by: %s', (order, outer) => {
  const sql = `SELECT (SELECT i.id FROM asks i WHERE i.owner = f.owner ORDER BY ${order} LIMIT 1) AS item FROM keys f ORDER BY f.id`;
  expect(outerNamesInOrderBy(sql)).toEqual(outer);
});

test('no statement of the acts walks a whole table', async () => {
  const plans = await Promise.all(
    settleHung(1, [2]).map(
      async ({ sql, params = [] }) =>
        await rig.db().read<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params as unknown[]),
    ),
  );
  const steps = plans.flatMap(each => (each.ok ? each.value.map(step => step.detail) : [JSON.stringify(each.error)]));
  expect(steps.filter(step => /^SCAN (?!t\b|l\b|k\b|json_each|placed|\(|CONSTANT|VIRTUAL|p\b)/u.test(step))).toEqual(
    [],
  );
});
