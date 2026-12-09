import { describe, test } from 'bun:test';
import should from 'should';
import { ROUNDS, world } from '../../support/world.ts';

const run = async (w: Awaited<ReturnType<typeof world>>, id: string, requestId?: string) => {
  const response = await w.host.request(
    'POST',
    `/v1/loops/${id}/run`,
    requestId === undefined ? {} : { headers: { 'x-fy-request-id': requestId } },
  );
  return { status: response.status, json: response.json<{ id?: string; runId?: string; error?: string }>() };
};

describe('POST /v1/loops/:loopId/run (Run now)', () => {
  test('queues one run of a loop that is on, keyed by the request id: a retry is the same run, a new click a new one', async () => {
    const w = await world({ loops: { rounds: { ...ROUNDS, on: { manual: true } } } });
    const first = await run(w, 'L1', 'click-1');
    should(first).containEql({ status: 200 });
    should(first.json).eql({ id: 'L1', runId: 'L1:r1' });
    should((await run(w, 'L1', 'click-1')).json).eql({ id: 'L1', runId: 'L1:r1' });
    should((await run(w, '~L1', 'click-2')).json).eql({ id: 'L1', runId: 'L1:r2' });
    // (the runner is woken at once, so a run may already be past `queued`: what matters is that there are two)
    should(
      w.db.rows<{ trigger_key: string }>('SELECT trigger_key FROM runs ORDER BY seq').map(row => row.trigger_key),
    ).eql(['manual:click-1', 'manual:click-2']);
    await w.host.stop();
  });

  test('a loop that is off, an unknown loop and a bad id are refused with a sentence, and nothing is queued', async () => {
    const w = await world({ loops: { rounds: ROUNDS, 'by-hand': { ...ROUNDS, enabled: false } } });
    const off = await run(w, 'L2', 'a');
    should([off.status, off.json.error]).eql([409, 'L2 is off: only a loop that is on can run']);
    should((await run(w, 'L9', 'b')).status).equal(404);
    should((await run(w, 'nope', 'c')).status).equal(404);
    should(w.db.rows('SELECT * FROM runs')).have.length(0);
    await w.host.stop();
  });

  test('a loop whose file is not in effect yet cannot run', async () => {
    const w = await world({ loops: { rounds: ROUNDS } });
    w.db.exec("INSERT INTO loops (slug, project, state, creator) VALUES ('waiting', 'unfiled', 'on', 'owner')");
    const id = w.db.rows<{ id: string }>("SELECT id FROM loops WHERE slug = 'waiting'")[0]?.id ?? '';
    const held = await run(w, id, 'a');
    should([held.status, held.json.error]).eql([409, `${id} has no file in effect yet: it waits for the owner`]);
    await w.host.stop();
  });

  test("a ferret cannot run a loop: the route is the owner's", async () => {
    const w = await world({ loops: { rounds: ROUNDS } });
    w.as(w.lead);
    should((await run(w, 'L1', 'a')).status).equal(403);
    await w.host.stop();
  });
});
