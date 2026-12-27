import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { APPEND_HINT, onlyAppended } from '../../../../daemon/lib/topics/append-only.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, human, jsonBody, routeDispatcher } from '../routes/support.ts';

/** Point 119: a topic is a living report. A put that only adds lines at the end earns one hint, never a refusal; a real rewrite earns none. */
const tab = (id: string, body: string, title = id) => ({ id, title, type: 'markdown', body });
const NOW = () => new Date().toISOString();
let rig: AsksRig;
let routes: ReturnType<typeof routeDispatcher>;
const idle = ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  const topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: idle,
  });
  routes = routeDispatcher(topicRoutes(topics, undefined, true));
});
afterAll(async () => await rig.dispose());

describe('what counts as only added at the end', () => {
  const before = [tab('status', 'Door is open.'), tab('plan', 'Paint it.')];
  test('longer words, or a new page at the end, with all old words as they were', () => {
    expect(onlyAppended(before, [tab('status', 'Door is open.\n- 12 Dec: painted'), before[1]!])).toBe(true);
    expect(onlyAppended(before, [...before, tab('log', 'new')])).toBe(true);
  });
  test('a rewrite, a removal, a reorder, a new page in the middle or no change is not an append', () => {
    expect(onlyAppended(before, [tab('status', 'Door is painted.'), before[1]!])).toBe(false);
    expect(onlyAppended(before, [before[0]!])).toBe(false);
    expect(onlyAppended(before, [before[1]!, before[0]!])).toBe(false);
    expect(onlyAppended(before, [before[0]!, tab('new', 'x'), before[1]!])).toBe(false);
    expect(onlyAppended(before, before)).toBe(false);
    expect(onlyAppended(before, [tab('status', 'Door is open.', 'Where it stands'), before[1]!])).toBe(false);
    expect(onlyAppended([], [tab('a', 'x')])).toBe(false);
  });
});

describe('a ferret that only appends gets one hint', () => {
  const send = async (method: string, path: string, who: object, body: object) =>
    await routes({ method, path, headers: who as never, body: JSON.stringify(body) });
  const base = { title: 'Shed', premise: 'The shed and its door.', context: 'The shed keeps the bikes dry.' };

  test('once per ferret and topic, in the answer of the put; a rewrite and the owner get none', async () => {
    const who = agentIn('hint-lead');
    const made = jsonBody(
      await send('POST', '/v1/topics', who, {
        topic: { ...base, tabs: [tab('status', 'Door is bare.')] },
        newItem: { reason: 'fixture' },
      }),
    ) as { id: string; etag: string };
    const put = async (tabs: object[], by: object = who, etag = '') => {
      const read = jsonBody(await send('GET', `/v1/topics/${made.id}`, human, {})) as { etag: string };
      return jsonBody(
        await send('PUT', `/v1/topics/${made.id}`, by, { etag: etag || read.etag, topic: { ...base, tabs } }),
      ) as { changed: boolean; hint?: string };
    };
    const first = await put([tab('status', 'Door is bare.\n- Monday: sanded')]);
    expect(first.changed).toBe(true);
    expect(first.hint).toBe(APPEND_HINT);
    const second = await put([tab('status', 'Door is bare.\n- Monday: sanded\n- Tuesday: primed')]);
    expect(second.changed).toBe(true);
    expect(second.hint).toBeUndefined();
    const rewritten = await put([tab('status', 'Door is primed; paint next.')]);
    expect(rewritten.hint).toBeUndefined();
    const owner = await put([tab('status', 'Door is primed; paint next.\n- note')], human);
    expect(owner.hint).toBeUndefined();
  });
});
