import { describe, expect, test } from 'bun:test';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/** A ferret says where a task really stands, over the real Board half: the command, the answer, the stored task and the card. */
const world = async () => {
  const base = await boot();
  const made = await makeTask(base.host);
  await base.store.write(made.id as never, async current => ({
    task: {
      ...(current as object),
      laneId: 'doing',
      work: { kind: 'make', stage: 'work', triage: triage(), spec: APPROVED_SPEC },
    } as never,
    result: undefined,
  }));
  const say = async (stage: string, reason?: string, who = 'ferret:f1', requestId?: string) =>
    await base.host.request('POST', `/v1/board/tasks/${made.id}/stage`, {
      body: { stage, ...(reason === undefined ? {} : { reason }) },
      headers: { ...as(who), ...(requestId === undefined ? {} : { 'x-request-id': requestId }) },
    });
  const card = async () =>
    (await base.host.request('GET', `/v1/board/tasks/${made.id}`, { headers: as('owner') })).json<{
      task: { wentBack?: string; work: { stage: string } };
    }>().task;
  return { ...base, id: made.id, say, card };
};

describe('the board is wrong: a ferret says so', () => {
  test('done, back, forward again: the card says who and why until it is built again, and no yes is asked twice', async () => {
    const w = await world();
    expect((await w.say('done', 'it is finished')).status).toBe(200);
    expect((await w.card()).wentBack).toBeUndefined();

    expect((await w.say('work', 'the wrong folder')).status).toBe(200);
    const back = await w.card();
    expect(back.work.stage).toBe('work');
    expect(back.wentBack).toMatch(/^Moved back by .+: the wrong folder$/u);

    expect((await w.say('done', 'now it is')).status).toBe(200);
    expect((await w.card()).wentBack).toBeUndefined();
    expect((await w.store.get(w.id as never))?.work.spec?.approved).toBeDefined();
    expect(w.everyAsk().filter(ask => ask.raiseKey?.startsWith('board.spec:'))).toEqual([]);
    await w.host.stop();
  });

  test('what it reads: the stage it has, a missing reason, a stranger, a proof nobody gave', async () => {
    const w = await world();
    expect((await w.say('work')).body).toContain('already');
    expect((await w.say('triage', 'wrong', 'ferret:stranger')).status).toBe(403);
    const bare = await w.say('triage');
    expect([bare.status, bare.body]).toEqual([200, expect.stringContaining('Moved without a reason.')]);
    const proven = await w.say('proven', 'it runs');
    expect([proven.status, proven.body]).toEqual([200, expect.stringContaining('the proof its plan asks for')]);
    await w.host.stop();
  });
});
