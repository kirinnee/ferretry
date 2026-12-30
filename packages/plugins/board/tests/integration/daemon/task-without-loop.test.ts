import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { Course, RoundRoles } from '../../../contract/index.ts';
import { LOOPS } from '../../../contract/loops-file.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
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

const world = async (running: () => boolean = () => false, title = 'Paint the fence green', loops = true) => {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1') });
  const base = await boot({
    store: new StubAsksV2Store(),
    through: withAgendas,
    // No git in its folder: what was changed cannot be read, and the owner is asked all the same.
    spawn: () => ({ stdout: '', stderr: 'fatal: not a git repository', exitCode: 128, signal: null }),
    realFerrets: { plugins: (loops ? [loopsOn(running)] : []) as never, fakes: { ferrets } },
  });
  const made = await makeTask(base.host, { title });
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
  /** What an older build kept for the task in `state/board/loops.json`; a text is written as it is. */
  const kept = (row: object | string): void =>
    base.host
      .state('board')
      .plant(LOOPS as never, typeof row === 'string' ? row : JSON.stringify({ format: 1, tasks: { [made.id]: row } }));
  const items = () => base.everyAsk().filter(ask => ask.raiseKey?.startsWith('board.no-review:'));
  const built = async () => await post('stage', { stage: 'built', reason: 'it is finished' });
  return { ...base, id: made.id, post, stage, atWork, kept, items, built };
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

  test('goes on while a loop still runs on it, and says so; with none it says nothing of one', async () => {
    let running = true;
    const w = await world(() => running);
    await w.atWork();
    const moved = await w.post('stage', { stage: 'built', reason: 'it is finished' });
    expect([moved.status, moved.body]).toEqual([
      200,
      expect.stringContaining('without the end of what still runs on it'),
    ]);
    expect(await w.stage()).toBe('built');
    running = false;
    await w.post('stage', { stage: 'work', reason: 'the wrong folder' });
    const again = await w.post('stage', { stage: 'built', reason: 'it is finished' });
    expect(JSON.parse(String(again.body)).next).toBeUndefined();
    await w.host.stop();
  });

  test('is not triaged at all when an old caller still sends a loop answer: one sentence, and nothing is written', async () => {
    const w = await world();
    const before = await w.store.get(w.id as never);
    const answer = await w.post('triage', { triage: triage(), loop: { answer: 'yes', why: 'it hurts' } });
    expect(answer.status).toBe(400);
    expect(JSON.stringify(answer.body)).toContain('a task knows no loop any more, so nothing was triaged');
    expect(await w.store.get(w.id as never)).toEqual(before as never);
    await w.host.stop();
  });
});

const AT = '2026-12-24T22:00:00.000Z';
const YES = { loop: 'yes', why: 'a mistake hurts', by: 'ferret', at: AT };
const ITS_NO = { loop: 'no', why: 'easy to undo', by: 'ferret', at: AT };
const HIS_NO = { loop: 'no', why: 'he said so', by: 'owner', words: 'no loop', at: AT };

for (const loops of [true, false])
  describe(`an answer from before the update, with Loops ${loops ? 'on' : 'off'}`, () => {
    test('"yes" and no round yet: its ferret takes the task to built', async () => {
      const w = await world(() => false, 'Paint the fence green', loops);
      w.kept(YES);
      await w.atWork();
      const moved = await w.built();
      expect(moved.status, String(moved.body)).toBe(200);
      expect(await w.stage()).toBe('built');
      expect(w.items()).toHaveLength(0);
      await w.host.stop();
    });

    test('a task about money that no loop looked at is finished by its lead, whatever a ferret answered or a damaged file says', async () => {
      for (const row of [undefined, YES, ITS_NO, '{ not json']) {
        const w = await world(() => false, 'Change the paint price', loops);
        if (row !== undefined) w.kept(row);
        await w.atWork();
        expect((await w.built()).status, JSON.stringify(row)).toBe(200);
        expect(await w.stage()).toBe('built');
        expect(w.items(), JSON.stringify(row)).toHaveLength(0);
        await w.host.stop();
      }
    });

    test('the owner’s own "no loop" counts on: nobody asks again what was answered', async () => {
      const w = await world(() => false, 'Change the paint price', loops);
      w.kept(HIS_NO);
      await w.atWork();
      const moved = await w.built();
      expect(moved.status, String(moved.body)).toBe(200);
      expect(await w.stage()).toBe('built');
      expect(w.items()).toHaveLength(0);
      await w.host.stop();
    });
  });
