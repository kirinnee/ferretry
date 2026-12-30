/**
 * A LEAD CLOSES AN ITEM OF A FERRET BELOW IT, and takes the close back, on a real `asks.sqlite` with made-up names. What decides: the close and its
 * line are ONE commit (a close with nobody named never exists), the owner's own press and what the owner closed are never touched, and the one door
 * the lead is let through on another ferret's board opens for the close alone.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { AskId, ItemDocument } from '../../../../contract/v2/index.ts';
import { askRoutes } from '../../../../daemon/lib/routes/ask-routes.ts';
import { resolvedOf } from '../../../../daemon/lib/routes/project.ts';
import { NO_SUB_FERRETS } from '../../../../daemon/lib/sub-ferret/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 27, 9, 0, 0);
interface Facts {
  readonly ended: boolean;
  readonly stoppedAt?: string;
  readonly project?: string;
}

let rig: AsksRig;
let topics: TopicsService;
let tick = 0;
let far = 0;
let told: { readonly ferret: string; readonly text: string; readonly sendId: string }[] = [];
let facts: Record<string, Facts> = {};
const projects = new Map<string, string>([
  ['ferret-a', 'garden'],
  ['ferret-b', 'garden'],
  ['ferret-c', 'shed'],
]);
const clock = { now: () => new Date(START + far + tick * 1000).toISOString() };
const service = (store = rig.store()) =>
  new TopicsService({
    store,
    asks: rig.service(),
    clock,
    publish: { changed: () => undefined },
    activity: (() => 'unavailable') as never,
    isHelper: async ferret => ferret.startsWith('helper'),
    isLeadOf: async (lead, ferret) => lead === 'lead-up' && /^(ferret|helper)-/u.test(ferret),
    nameOf: async ferret => `Name-${ferret}`,
    projectOf: async ferret => projects.get(ferret),
    ferretFacts: async ferret => facts[ferret] ?? { ended: false, project: projects.get(ferret) },
    tell: async (ferret, text, sendId) => void told.push({ ferret, text, sendId }),
  });
beforeAll(async () => {
  rig = await asksRig();
  topics = service();
});
afterAll(async () => await rig.dispose());
beforeEach(() => {
  told = [];
  facts = {};
});
// A ferret may have 20 open items at once: those of a test that is over make room.
afterEach(async () => {
  far = 0;
  await rig.store().commit({
    request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
    statements: [{ sql: "UPDATE asks SET state = 'dismissed' WHERE kind = 'agenda' AND state = 'open'", params: [] }],
    changes: [],
  });
});

const meta = (by = 'host', requestId: string = crypto.randomUUID()) => ({ requestId, by });
const num = (id: string): number => Number(id.slice(1));
const signs = () => `n${crypto.randomUUID().slice(0, 8)}`;
const refusal = async (promise: Promise<unknown>): Promise<string> => {
  const error: unknown = await promise.then(
    () => undefined,
    failure => failure,
  );
  expect(error).toBeInstanceOf(Error);
  return (error as Error).message;
};
const rows = async (sql: string, params: readonly unknown[] = []) =>
  await rig.store().rows<Record<string, unknown>>({ sql: `${sql} LIMIT 100000`, params: [...params] });
const row = async (id: string) =>
  (await rows('SELECT * FROM asks WHERE id = ?', [num(id)]))[0] as Record<string, unknown>;
const stateOf = async (id: string) => String((await row(id)).state);
const write = async (sql: string, ...params: readonly (string | number)[]): Promise<void> => {
  const done = await rig.store().commit({
    request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
    statements: [{ sql, params, expectChanges: 1 }],
    changes: [],
  });
  expect(done).toMatchObject({ ok: true });
};
const factOf = async (id: string) => {
  const found = (
    await rows("SELECT json_extract(content_json, '$.tidy') AS t FROM ask_versions WHERE ask_id = ? ORDER BY v DESC", [
      num(id),
    ])
  )[0]?.t;
  return typeof found === 'string' ? (JSON.parse(found) as Record<string, unknown>) : undefined;
};
const lines = async (id: string) =>
  (await rows('SELECT who, text FROM ask_messages WHERE ask_id = ? ORDER BY seq', [num(id)])).map(
    each => `${String(each.who)}: ${String(each.text)}`,
  );

const topic = async (by = 'ferret-a') => {
  tick += 1;
  return (
    await topics.createTopic(
      'asks',
      { topic: { title: `Subject ${signs()}`, premise: `About ${signs()}`, tabs: [] } },
      meta(by),
      undefined,
      { near: false },
    )
  ).id;
};
type Shape = Partial<Omit<ItemDocument, 'topic'>>;
const gotIt = (more: Shape = {}): Shape => ({ type: 'got-it', now: 'The report is ready.', ...more });
const choice = (more: Shape = {}): Shape => ({
  type: 'choice',
  now: 'Two ways stand open.\n\nPick the one you want.',
  options: [{ label: 'North' }, { label: 'South', detail: 'It is slower.' }],
  recommended: 'North',
  why: 'It is nearer.',
  ...more,
});
const item = async (on: AskId, shape: Shape = choice(), by = 'ferret-a') => {
  tick += 1;
  return (
    await topics.createItem(
      'asks',
      {
        item: {
          topic: on,
          title: `Item ${signs()}`,
          overview: [{ label: 'Context', text: `Why: ${signs()}` }],
          tabs: 'not-needed',
          after: 'Then it goes on.',
          links: { tasks: ['F12'], artifacts: [] },
          ...shape,
        } as ItemDocument,
      },
      meta(by),
      { near: false },
    )
  ).id;
};
const answer = async (id: string, reply: unknown = { type: 'choice', choice: 'south' }) => {
  tick += 1;
  const found = await topics.readAgenda(id as AskId, { existing: false });
  return await topics.answerAgenda('asks', id as AskId, { etag: found?.etag, reply } as never, meta('device:phone'));
};
const program = async (on: AskId, key: string) => {
  tick += 1;
  return await topics.raiseAgenda(
    'board',
    {
      agenda: {
        title: `Plan ${signs()}`,
        topic: on,
        premise: 'The plan stands.',
        context: '',
        whereWeAre: 'It waits.',
        rounds: [{ action: { type: 'got-it' }, after: 'It starts.' }],
        links: { tasks: ['F12'], artifacts: [] },
      },
      urgency: 1,
    },
    { requestId: crypto.randomUUID(), raiseKey: key },
    'ferret-a',
  );
};
const close = async (by: string, id: string, why: string | null = 'the plan changed') => {
  tick += 1;
  return await topics.closeItem(by, id as AskId, why === null ? {} : { why });
};
const undo = async (by: string, id: string) => {
  tick += 1;
  return await topics.unjoinItem(by, id as AskId);
};
const gone = (ferret: string, project = 'garden') => {
  facts[ferret] = { ended: false, project, stoppedAt: new Date(START - 5 * DAY).toISOString() };
};

describe('a lead above closes an item of a ferret below it', () => {
  test('even one that waits for the owner: archived and withdrawn, the fact and the line in one commit, the ferret told', async () => {
    const mine = await item(await topic());
    const before = await row(mine);
    const done = await close('lead-up', mine);
    expect(done).toMatchObject({ closed: true, item: mine });
    expect(done.notes[0]).toStartWith(`take it back with: fy agenda merge --undo ${mine} (until `);
    expect(await row(mine)).toMatchObject({
      state: 'archived',
      close_reason: 'withdrawn',
      version: Number(before.version) + 1,
    });
    expect(await factOf(mine)).toMatchObject({
      kind: 'closed',
      what: 'item',
      by: 'lead-up',
      byName: 'Name-lead-up',
      why: 'the plan changed',
      v: Number(before.version) + 1,
    });
    expect((await lines(mine)).at(-1)).toBe('lead-up: Name-lead-up closed it: the plan changed');
    expect(told).toEqual([
      expect.objectContaining({
        ferret: 'ferret-a',
        text: `^${mine} was closed by Name-lead-up: the plan changed. The owner did not dismiss it.`,
      }),
    ]);
  });

  test('the line is the lead’s, on the list of the closed ones, and the owner’s page keeps the note beside it', async () => {
    const mine = await item(await topic());
    await close('lead-up', mine, 'not this year');
    expect(
      await rows('SELECT text FROM ask_messages WHERE ask_id = ? AND at = (SELECT closed_at FROM asks WHERE id = ?)', [
        num(mine),
        num(mine),
      ]),
    ).toEqual([{ text: 'Name-lead-up closed it: not this year' }]);
  });

  test('without a why it is refused, and nothing changes', async () => {
    const mine = await item(await topic());
    expect(await refusal(close('lead-up', mine, null))).toContain('say why');
    expect(await refusal(close('lead-up', mine, '   '))).toContain('say why');
    expect(await stateOf(mine)).toBe('open');
    expect(await factOf(mine)).toBeUndefined();
  });

  test('closed twice, or closed by the owner already: no error, nothing written', async () => {
    const [first, second] = [await item(await topic()), await item(await topic())];
    await close('lead-up', first);
    const again = await close('lead-up', first);
    expect(again).toMatchObject({ closed: false, notes: [`^${first} is closed already`] });
    tick += 1;
    await rig
      .service()
      .close('asks', second as never, { reason: 'dismissed' }, { requestId: crypto.randomUUID(), by: 'host' });
    const version = (await row(second)).version;
    expect(await close('lead-up', second)).toMatchObject({ closed: false });
    expect((await row(second)).version).toBe(version);
    expect(await factOf(second)).toBeUndefined();
  });

  test('an answered item stays while its ferret can still act on it, and closes when the ferret is gone', async () => {
    const [near, far1] = [await item(await topic()), await item(await topic('ferret-b'), choice(), 'ferret-b')];
    await answer(near);
    await answer(far1);
    expect(await refusal(close('lead-up', near))).toContain('answered and its ferret still has to act on it');
    gone('ferret-b');
    expect(await close('lead-up', far1)).toMatchObject({ closed: true });
    expect(await stateOf(far1)).toBe('archived');
  });
});

describe('the owner reads who closed it, and what was put off stays put off', () => {
  test('the resolved item names the lead, not the ferret that asked', async () => {
    const mine = await item(await topic());
    await close('lead-up', mine, 'not this year');
    const found = await rig.store().ask(num(mine));
    const closers = await rig.service().dismissers([num(mine)]);
    expect(closers.get(num(mine))).toBe('lead-up');
    expect(resolvedOf(found as never, closers)).toMatchObject({ resolvedBy: 'agent', resolvedBySession: 'lead-up' });
    expect(resolvedOf(found as never)).toMatchObject({ resolvedBy: 'agent', resolvedBySession: 'ferret-a' });
  });

  test('an item the owner put off (Later) is closed, and the Undo gives it back put off with the same time', async () => {
    const mine = await item(await topic());
    await write("UPDATE asks SET snoozed_until = '2027-01-05T00:00:00.000Z' WHERE id = ?", num(mine));
    await close('lead-up', mine);
    expect(await stateOf(mine)).toBe('archived');
    await undo('lead-up', mine);
    expect(await row(mine)).toMatchObject({ state: 'open', snoozed_until: '2027-01-05T00:00:00.000Z' });
  });
});

describe('what stays', () => {
  test('a question of the program that stands on the item, a Request and a plan of the program', async () => {
    const on = await topic();
    const holds = await item(on, gotIt({ tabs: [{ id: 'f77', 'from-work': 'spec', task: 'F77' }] } as never));
    await program(on, 'board.spec:F77:v1');
    expect(await refusal(close('lead-up', holds))).toContain('question that waits for the owner stands on');
    const request = await item(on);
    await write(
      "INSERT INTO ask_requests (ask_id, request_json, place, expires_at, problem_key) VALUES (?, '{}', 'request', '2030-01-01T00:00:00.000Z', 'k1')",
      num(request),
    );
    expect(await refusal(close('lead-up', request))).toContain('a Request');
    const plan = await item(on);
    await write(
      "UPDATE asks SET raised_by = 'daemon', about_kind = 'ferret', about_ref = 'ferret-a' WHERE id = ?",
      num(plan),
    );
    expect(await refusal(close('lead-up', plan))).toContain('a question of the program');
    for (const id of [holds, request, plan]) expect(await stateOf(id)).toBe('open');
  });

  test('what the owner asked back stays until its ferret has answered; a gone ferret does not hold it', async () => {
    const [near, far1] = [await item(await topic()), await item(await topic('ferret-b'), choice(), 'ferret-b')];
    // By the real road: the owner types words back on the open question (a clarify act: the item is answered, the ferret's turn).
    for (const id of [near, far1]) await answer(id, { type: 'words', text: 'why not South?' });
    const before = await row(near);
    expect(await refusal(close('lead-up', near))).toContain('still has to act on it');
    expect(await row(near)).toEqual(before);
    gone('ferret-b');
    expect(await close('lead-up', far1)).toMatchObject({ closed: true });
  });

  test('a question back that waits on its ferret keeps the item; a gone ferret does not hold it', async () => {
    const [near, far1] = [await item(await topic()), await item(await topic('ferret-b'), choice(), 'ferret-b')];
    const first = 2_000_000_000 + Math.floor(Math.random() * 1_000_000);
    for (const [at, id] of [near, far1].entries()) {
      await write("UPDATE asks SET waiting = 'ferret' WHERE id = ?", num(id));
      await write(
        "INSERT INTO ask_acts (answer_id, seq, ask_id, raiser, by, effect, answer_json, at) VALUES (?, ?, ?, 'asks', 'host', 'needs-info', '{}', '2026-12-27T10:00:00.000Z')",
        crypto.randomUUID(),
        first + at,
        num(id),
      );
    }
    const before = await row(near);
    expect(await refusal(close('lead-up', near))).toContain('said something on');
    expect(await row(near)).toEqual(before);
    gone('ferret-b');
    expect(await close('lead-up', far1)).toMatchObject({ closed: true });
  });

  test('a line the owner wrote on it after its ferret last wrote it keeps it too', async () => {
    const mine = await item(await topic());
    await write(
      "INSERT INTO ask_messages (ask_id, seq, who, text, at) SELECT ?, coalesce(max(seq), 0) + 1, 'device:phone', 'wait, not this one', '2100-01-01T00:00:00.000Z' FROM ask_messages WHERE ask_id = ?",
      num(mine),
      num(mine),
    );
    const before = await row(mine);
    expect(await refusal(close('lead-up', mine))).toContain('said something on');
    expect(await row(mine)).toEqual(before);
  });

  test('its ferret answering him with a line of its own frees it: the lead closes it then', async () => {
    const mine = await item(await topic());
    await write(
      "INSERT INTO ask_messages (ask_id, seq, who, text, at) SELECT ?, coalesce(max(seq), 0) + 1, 'device:phone', 'wait, not this one', '2100-01-01T00:00:00.000Z' FROM ask_messages WHERE ask_id = ?",
      num(mine),
      num(mine),
    );
    expect(await refusal(close('lead-up', mine))).toContain('said something on');
    await write(
      "INSERT INTO ask_messages (ask_id, seq, who, text, at) SELECT ?, coalesce(max(seq), 0) + 1, 'ferret-a', 'it is slower, so not South', '2100-01-02T00:00:00.000Z' FROM ask_messages WHERE ask_id = ?",
      num(mine),
      num(mine),
    );
    expect(await close('lead-up', mine)).toMatchObject({ closed: true });
  });

  test('a join writes the item it goes into anew, and that is no answer to the owner’s words', async () => {
    const on = await topic();
    const [mine, told] = [await item(on), await item(on, gotIt())];
    await answer(told, { type: 'got-it' });
    // The owner's line stands after the ferret's last version and before the join that writes the item anew.
    tick += 1;
    await write(
      "INSERT INTO ask_messages (ask_id, seq, who, text, at) SELECT ?, coalesce(max(seq), 0) + 1, 'device:phone', 'wait, not this one', ? FROM ask_messages WHERE ask_id = ?",
      num(mine),
      clock.now(),
      num(mine),
    );
    tick += 1;
    await topics.joinItems('lead-up', mine as AskId, { from: [told as AskId], why: 'the same subject' });
    const before = await row(mine);
    expect(await refusal(close('lead-up', mine))).toContain('said something on');
    expect(await row(mine)).toEqual(before);
  });

  test('a helper, a living lead beside, and a lead of another project learn nothing and close nothing', async () => {
    const mine = await item(await topic());
    expect(await refusal(close('helper-1', mine))).toContain('helper');
    expect(await refusal(close('ferret-b', mine))).toContain('write to Name-ferret-a');
    gone('ferret-a');
    expect(await refusal(close('ferret-c', mine))).toContain('another project');
    for (const text of [await refusal(close('ferret-c', mine))]) expect(text).not.toContain('Item ');
    expect(await stateOf(mine)).toBe('open');
  });
});

describe('a lead of the project, for what a gone ferret left', () => {
  test('an open question stays, a result that only tells goes: the guard stands in the commit', async () => {
    gone('ferret-b');
    const on = await topic('ferret-b');
    const [asks, tells] = [await item(on, choice(), 'ferret-b'), await item(on, gotIt(), 'ferret-b')];
    await write("UPDATE asks SET waiting = 'ferret' WHERE id = ?", num(tells));
    expect(await refusal(close('ferret-a', asks))).toContain('still asks the owner something');
    expect(await close('ferret-a', tells)).toMatchObject({ closed: true });
    expect(await factOf(tells)).toMatchObject({ by: 'ferret-a', byName: 'Name-ferret-a' });
  });

  test('a question put on it in the very moment of the close keeps it open', async () => {
    gone('ferret-b');
    const on = await topic('ferret-b');
    const tells = await item(on, gotIt(), 'ferret-b');
    await write("UPDATE asks SET waiting = 'ferret' WHERE id = ?", num(tells));
    let raced = false;
    const store = rig.store();
    const slow = service(
      new Proxy(store, {
        get(target, name) {
          const value = Reflect.get(target, name) as unknown;
          if (name !== 'commit') return typeof value === 'function' ? value.bind(target) : value;
          return async (mutation: Parameters<typeof store.commit>[0]) => {
            if (!raced && mutation.request.requestId.startsWith('close-item')) {
              raced = true;
              await write("UPDATE asks SET waiting = 'owner' WHERE id = ?", num(tells));
              await write("UPDATE ask_objects SET action = 'choice' WHERE ask_id = ?", num(tells));
            }
            return await store.commit(mutation);
          };
        },
      }),
    );
    expect(await refusal(slow.closeItem('ferret-a', tells as never, { why: 'gone' }))).toContain(
      'still asks the owner',
    );
    expect(await stateOf(tells)).toBe('open');
    expect(await factOf(tells)).toBeUndefined();
  });
});

describe('the Undo', () => {
  test('opens it as it was with its fact gone and tells the ferret', async () => {
    const into = await item(await topic());
    await close('lead-up', into);
    told = [];
    const back = await undo('lead-up', into);
    expect(back).toMatchObject({ undone: true, item: into, from: into, notes: [] });
    expect(await row(into)).toMatchObject({ state: 'open', close_reason: null });
    expect(await factOf(into)).toBeUndefined();
    expect(told.map(each => each.text)).toEqual([`^${into} is open again: the close by Name-lead-up was taken back.`]);
  });

  test('an answered item goes back to answered, with the owner’s time', async () => {
    const mine = await item(await topic());
    await answer(mine);
    gone('ferret-a');
    const before = await row(mine);
    await close('lead-up', mine);
    expect(await row(mine)).toMatchObject({ state: 'archived', closed_at: before.closed_at });
    await undo('lead-up', mine);
    expect(await row(mine)).toMatchObject({ state: 'answered', closed_at: before.closed_at });
  });

  test('refused when something was written on it since, by the owner’s word or its ferret raising the same anew', async () => {
    const [written, same] = [await item(await topic()), await item(await topic())];
    await close('lead-up', written);
    await write(
      "INSERT INTO ask_messages (ask_id, seq, who, text, at) SELECT ?, MAX(seq) + 1, 'host', 'wait', '2026-12-27T10:00:00.000Z' FROM ask_messages WHERE ask_id = ?",
      num(written),
      num(written),
    );
    expect(await refusal(undo('lead-up', written))).toContain('written on');
    expect(await stateOf(written)).toBe('archived');
    await close('lead-up', same);
    await write("UPDATE asks SET raise_key = 'same-key' WHERE id = ?", num(same));
    const again = await item(await topic());
    await write("UPDATE asks SET raise_key = 'same-key' WHERE id = ?", num(again));
    expect(await refusal(undo('lead-up', same))).toContain('asked the same again');
  });

  test('the ferret does not take its lead’s close back by itself, and a closed topic holds the Undo', async () => {
    const [on, other] = [await topic(), await item(await topic())];
    const mine = await item(on);
    await close('lead-up', mine);
    await close('lead-up', other);
    expect(await refusal(undo('ferret-a', other))).toContain('only Name-lead-up, a lead above or the owner');
    tick += 1;
    await topics.closeTopic('ferret-a', on, 'all done');
    expect(await refusal(undo('lead-up', mine))).toContain('is closed: open it again first');
    expect(await stateOf(mine)).toBe('archived');
    expect(await undo('lead-up', other)).toMatchObject({ undone: true });
  });

  test('day 29 still works, day 31 not; the owner’s own close is no Undo of a lead, and a helper cannot', async () => {
    const [mine, late, helped] = [await item(await topic()), await item(await topic()), await item(await topic())];
    await close('lead-up', mine);
    far = 29 * DAY;
    expect(await undo('lead-up', mine)).toMatchObject({ undone: true });
    await close('lead-up', late);
    far = 61 * DAY;
    expect(await refusal(undo('lead-up', late))).toContain('30 days');
    far = 0;
    await close('lead-up', helped);
    expect(await refusal(undo('helper-1', helped))).toContain('helper');
    await write(
      "UPDATE ask_versions SET content_json = json_set(content_json, '$.tidy.by', 'owner') WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)",
      num(helped),
      num(helped),
    );
    expect(await refusal(undo('lead-up', helped))).toContain('only the owner takes it back');
  });
});

describe('the door of a ferret’s agenda: the close alone', () => {
  const door = () =>
    routeDispatcher(
      askRoutes(
        rig.service(),
        {
          sessions: { has: async () => true },
          subFerrets: { ...NO_SUB_FERRETS, leadOf: async () => undefined, addressOf: async id => `callsign-${id}` },
          focus: { focusOf: async () => null },
          near: false,
          reach: {
            mayTouch: async (caller, target) => caller === target || (caller === 'lead-up' && target === 'ferret-a'),
            startedByWarden: async () => false,
          },
          closeItem: async (ref, by, input) => await topics.closeItem(by, ref, input),
        },
        clock,
      ),
    );
  const act = async (who: object, body: object, board = 'ferret-a') =>
    await door()({
      method: 'POST',
      path: `/v1/ferrets/${board}/agenda`,
      headers: who as never,
      body: JSON.stringify(body),
    });

  test('a lead dismisses an item of its sub-ferret with a note: closed, the Undo line comes back; no note is refused', async () => {
    const mine = await item(await topic());
    const refused = await act(agentIn('lead-up'), { action: 'dismiss', id: mine });
    expect(refused.status).toBe(400);
    const done = await act(agentIn('lead-up'), { action: 'dismiss', id: mine, note: 'not needed now' });
    expect(done.status).toBe(200);
    expect(String(jsonBody(done).notes)).toContain(`fy agenda merge --undo ${mine}`);
    expect(await stateOf(mine)).toBe('archived');
    expect(await factOf(mine)).toMatchObject({ kind: 'closed', byName: 'Name-lead-up' });
  });

  test('every other act of the lead on that board stays refused, as before', async () => {
    const mine = await item(await topic());
    const calls: object[] = [
      { action: 'resolve', id: mine, response: { type: 'choice', choice: 'north' } },
      { action: 'snooze', id: mine, until: '2027-01-02T00:00:00.000Z' },
      { action: 'unsnooze', id: mine },
    ];
    for (const body of calls) expect((await act(agentIn('lead-up'), body)).status).toBe(403);
    const write403 = await door()({
      method: 'PUT',
      path: `/v1/ferrets/ferret-a/agenda/${mine}/document`,
      headers: agentIn('lead-up') as never,
      body: '{}',
    });
    expect([403, 404, 405]).toContain(write403.status);
    expect(await stateOf(mine)).toBe('open');
  });

  test('a ferret of another board, a helper and a wrong board learn nothing; the owner’s press is as it always was', async () => {
    const mine = await item(await topic());
    const stranger = await act(agentIn('ferret-c'), { action: 'dismiss', id: mine, note: 'x' });
    expect([403, 404]).toContain(stranger.status);
    expect(String(stranger.body)).not.toContain('Item ');
    const wrongBoard = await act(agentIn('lead-up'), { action: 'dismiss', id: mine, note: 'x' }, 'ferret-b');
    expect(wrongBoard.status).toBe(404);
    expect(await stateOf(mine)).toBe('open');
    expect((await act(human, { action: 'dismiss', id: mine })).status).toBe(200);
    expect(await row(mine)).toMatchObject({ state: 'dismissed', close_reason: 'dismissed' });
  });
});
