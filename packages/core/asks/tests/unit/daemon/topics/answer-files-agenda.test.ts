/**
 * An answer WITH FILES to a V2 agenda raised by an agent whose own source applies it (the TopicsService path, PendingAnswer.said): a slow
 * apply is refused `source_timeout`, then settles; the SAME request id and body then succeeds, the source applied once, and ONE effect carries
 * the words and the files.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { AgendaCreate } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const A = `att_${'a'.repeat(64)}`;
const B = `att_${'b'.repeat(64)}`;
const HELD: Record<string, string> = { [A]: 'a.png', [B]: 'b.pdf' };
const NOW = '2026-12-19T17:00:00.000Z';
let rig: AsksRig;
let topics: TopicsService;
beforeAll(async () => {
  rig = await asksRig({
    applyDeadlineMs: 60,
    files: async (_ferret, ids) =>
      ids.filter(id => HELD[id] !== undefined).map(id => ({ id, name: HELD[id] as string })),
  });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => NOW },
    publish: { changed: () => {} },
    activity: () => 'unavailable',
  });
});
afterAll(async () => await rig.dispose());

const queued = async () => {
  const read = await rig
    .db()
    .read<{ effect_id: string; payload: string }>('SELECT effect_id, payload FROM outbox ORDER BY effect_id LIMIT 10');
  if (!read.ok) throw new Error('outbox unreadable');
  return read.value.map(
    row => JSON.parse(row.payload) as { ferret: string; text: string; files?: { id: string; name: string }[] },
  );
};

test('a slow source.apply: source_timeout first, then ONE apply and ONE effect with the words and the files, the retry being the same body and id', async () => {
  // The topic is the agent's own, carried by a plugin (the way a ferret's board writes reach Asks), and so is its agenda.
  const topic = await topics.createTopic(
    'asks',
    { topic: { title: 'T', premise: 'P', tabs: [] }, urgency: 1 },
    { requestId: crypto.randomUUID(), by: 'f-agent' },
  );
  const create: AgendaCreate = {
    urgency: 1,
    agenda: {
      title: 'Which one?',
      topic: topic.id,
      premise: 'One answer, once.',
      context: '',
      whereWeAre: 'No answer yet.',
      rounds: [
        {
          action: {
            type: 'choice',
            options: [
              { id: 'blue', label: 'Blue' },
              { id: 'red', label: 'Red' },
            ],
            recommended: 'blue',
            why: 'It is the pick.',
          },
          after: 'Done.',
        },
      ],
      links: { tasks: [], artifacts: [] },
    },
  };
  let release = (): void => undefined;
  const held = new Promise<void>(resolve => (release = resolve));
  let applied = 0;
  rig
    .service()
    .view('f-agent')
    .registerSource({
      apply: async () => {
        applied += 1;
        await held;
        return 'applied' as const;
      },
    } as never);
  const id = (await topics.createAgenda('asks', create, { requestId: crypto.randomUUID(), by: 'f-agent' })).id;
  const read = await topics.readAgenda(id, { existing: false });
  if (read === undefined) throw new Error('no agenda');
  const body = {
    etag: read.etag,
    reply: { type: 'choice' as const, choice: 'blue' },
    attachmentIds: [B, A],
  };
  const meta = { requestId: 'same-id-1', by: 'host' } as const;
  const first = await topics.answerAgenda('asks', id, body as never, meta).then(
    () => undefined,
    error => error as { code?: string; message: string },
  );
  expect(`${first?.code}: ${first?.message}`).toContain('source_timeout');
  release();
  for (let tries = 0; tries < 5000 && (await queued()).length === 0; tries += 1)
    await new Promise(resolve => setImmediate(resolve));
  // The SAME body and request id again: it succeeds, and nothing is applied or delivered a second time.
  await topics.answerAgenda('asks', id, body as never, meta);
  expect(applied).toBe(1);
  const effects = await queued();
  expect(effects).toHaveLength(1);
  // the files go in the order the owner sent them
  expect(effects[0]?.files).toEqual([
    { id: B, name: 'b.pdf' },
    { id: A, name: 'a.png' },
  ]);
});
