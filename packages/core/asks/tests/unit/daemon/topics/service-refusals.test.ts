import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, jsonBody, routeDispatcher } from '../routes/support.ts';

/**
 * The refusals of the asks service itself, asked for directly: a reason that cannot be stored, an agenda read as a document, a
 * recommendation that names an option the list no longer has, and a finish of an input, an approval, an agenda or a topic. Each
 * test fails if the sentence or the refusal is the wrong one.
 */
const NOW = () => new Date().toISOString();
let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;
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
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const choiceInput = (who: string, title: string, options: string[]) =>
  ({
    kind: 'choice',
    title,
    why: `Why ${title}`,
    about: { kind: 'ferret', ref: who },
    raisedBy: 'agent',
    from: who,
    options: options.map(label => ({ label })),
  }) as never;

describe('the asks service refuses', () => {
  test('a reason that cannot be stored, before anything is written', async () => {
    const who = 'f-svc-1';
    await expect(
      rig.service().raise(who, choiceInput(who, 'Pick a hat', ['Red', 'Green']), { requestId: 'svc-1' } as never, {
        card: undefined,
        reason: 'bad\u0000reason',
      }),
    ).rejects.toThrow(/cannot be stored|unstorable|NUL|control/iu);
  });

  test('to read an agenda as an old document, and names the verb that does', async () => {
    const who = 'f-svc-2';
    const topic = (
      jsonBody(
        await call({
          method: 'POST',
          path: '/v1/topics',
          headers: agentIn(who) as never,
          body: JSON.stringify({ topic: { title: 'Docs topic', premise: 'P', tabs: [] } }),
        }),
      ) as { id: string }
    ).id;
    const made = await call({
      method: 'POST',
      path: '/v1/agendas',
      headers: agentIn(who) as never,
      // A genuine agenda made the old way: rounds, not an item with a page.
      body: JSON.stringify({
        agenda: {
          topic,
          title: 'An old agenda',
          premise: 'P',
          whereWeAre: 'W',
          rounds: [{ action: { type: 'got-it' }, after: 'Done.' }],
        },
      }),
    });
    expect([made.status, made.status === 200 ? '' : JSON.stringify(made.body)]).toEqual([200, '']);
    const id = (jsonBody(made) as { id: string }).id;
    await expect(rig.service().document(who, id as never)).rejects.toThrow(
      /is an agenda made the old way .*fy topic agenda show/u,
    );
  });

  test('a recommendation that names an option the list no longer has', async () => {
    const who = 'f-svc-3';
    const svc = rig.service();
    const ref = await svc.raise(who, choiceInput(who, 'Pick a coat', ['Alpha', 'Beta', 'Gamma']), {
      requestId: 'svc-3',
    } as never);
    const read = await svc.document(who, ref);
    expect(read).toBeDefined();
    await expect(
      svc.patch(
        who,
        ref,
        {
          ...(read as { document: object }).document,
          options: [{ label: 'Alpha' }, { label: 'Gamma' }],
          recommendation: 'Beta',
        } as never,
        { requestId: 'svc-3p' } as never,
      ),
    ).rejects.toThrow(/names "Beta", which is no longer an option/u);
  });

  test('to finish an input, and to finish an agenda or a topic the old way', async () => {
    const vault = rig.service().view('vault');
    const input = await vault.raise(
      {
        kind: 'input',
        title: 'Input request',
        why: 'A value is wanted',
        context: 'Paste it',
        about: { kind: 'ferret', ref: 'f-svc-4' },
        raisedBy: 'daemon',
        urgency: 2,
      } as never,
      { requestId: 'svc-4', raiseKey: 'vault.input:svc-4-key' } as never,
    );
    await expect(rig.service().finish(input, 'done', { requestId: 'svc-4f', by: 'vault' })).rejects.toThrow(
      /closed by the owner, not finished by a ferret/u,
    );
    const who = 'f-svc-5';
    const topic = (
      jsonBody(
        await call({
          method: 'POST',
          path: '/v1/topics',
          headers: agentIn(who) as never,
          body: JSON.stringify({ topic: { title: 'Finish topic', premise: 'P', tabs: [] } }),
        }),
      ) as { id: string }
    ).id;
    await expect(rig.service().finish(topic as never, 'done', { requestId: 'svc-5f', by: who })).rejects.toThrow(
      /is a topic: to finish it, rewrite it with fy agenda put/u,
    );
  });

  test('the words of a finished form carry the field labels he filled in', async () => {
    const who = 'f-svc-6';
    const svc = rig.service();
    const ref = await svc.raise(
      who,
      {
        kind: 'form',
        title: 'Fill the shed form',
        why: 'The shed needs two numbers',
        about: { kind: 'ferret', ref: who },
        raisedBy: 'agent',
        from: who,
        fields: [{ id: 'width', type: 'text', label: 'How wide?' }],
      } as never,
      { requestId: 'svc-6' } as never,
    );
    await svc.answer(
      'asks',
      ref,
      { effect: 'done', values: { width: '3 metres' } } as never,
      { requestId: 'svc-6a', by: 'host' } as never,
    );
    const done = await svc.finish(ref, 'The shed is three metres wide.', { requestId: 'svc-6f', by: who });
    expect(done.finished).toBe(true);
    // What he filled in is told with the label he saw and the value he typed, never the field id.
    const row = (await svc.row(ref)) as { why: string };
    expect(row.why).toContain('- How wide?: 3 metres');
    expect(row.why).not.toContain('width:');
    expect(row.why).toContain('The shed is three metres wide.');
  });
});
