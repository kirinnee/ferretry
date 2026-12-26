import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { Course, RoundRoles } from '../../../contract/index.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/** Tasks are just tasks (the owner, 25 Dec 2026), over the real Board half with Loops ON: only a loop that really runs holds one back. */
const WHY = 'its loop still runs: wait for its end';

const loopsOn = (running: () => boolean) =>
  implementDaemon(
    definePlugin({
      ...{ id: 'rounds', title: 'Rounds (fake)', version: '5.0.0', api: 5, core: false, kinds: [] },
      hooks: { takes: [{ hook: RoundRoles }, { hook: Course }] },
    }),
    {
      build: () => ({
        hooks: {
          'board.round-roles': () => [{ id: 'rounds', item: {} }],
          'board.course': () => [
            {
              id: 'rounds',
              item: {
                holds: async (asked: readonly { task: string }[]) =>
                  new Map(running() ? asked.map(each => [each.task, { why: WHY }]) : []),
              },
            },
          ],
        },
      }),
    },
  );

const world = async (running: () => boolean = () => false) => {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1') });
  const base = await boot({ realFerrets: { plugins: [loopsOn(running)] as never, fakes: { ferrets } } });
  const made = await makeTask(base.host, { title: 'Paint the fence green' });
  const post = async (path: string, body: object) =>
    await base.host.request('POST', `/v1/board/tasks/${made.id}/${path}`, { body, headers: as('ferret:f1') });
  const stage = async () => (await base.store.get(made.id as never))?.work.stage;
  const atWork = async () =>
    await base.store.write(
      made.id as never,
      async current =>
        ({
          task: {
            ...(current as object),
            laneId: 'doing',
            work: { kind: 'make', stage: 'work', triage: triage(), spec: APPROVED_SPEC },
          } as never,
          result: undefined,
        }) as never,
    );
  return { ...base, post, stage, atWork };
};

describe('a task with Loops switched on', () => {
  test('is triaged without a word about a loop', async () => {
    const w = await world();
    const answer = await w.post('triage', { triage: triage() });
    expect(answer.status, String(answer.body)).toBe(200);
    expect(JSON.stringify(answer.body)).not.toMatch(/\bloops?\b|\brounds?\b/iu);
    await w.host.stop();
  });

  test('that is bigger than tiny goes to built by its own ferret when no loop took it', async () => {
    const w = await world();
    await w.atWork();
    const moved = await w.post('stage', { stage: 'built', reason: 'it is finished' });
    expect(moved.status, String(moved.body)).toBe(200);
    expect(await w.stage()).toBe('built');
    await w.host.stop();
  });

  test('stays at work while a loop runs on it, in the words of the loop, and goes on when that ended', async () => {
    let running = true;
    const w = await world(() => running);
    await w.atWork();
    const held = await w.post('stage', { stage: 'built', reason: 'it is finished' });
    expect(held.status).toBe(409);
    expect(JSON.stringify(held.body)).toContain(WHY);
    expect(await w.stage()).toBe('work');
    running = false;
    expect((await w.post('stage', { stage: 'built', reason: 'it is finished' })).status).toBe(200);
    expect(await w.stage()).toBe('built');
    await w.host.stop();
  });
});
