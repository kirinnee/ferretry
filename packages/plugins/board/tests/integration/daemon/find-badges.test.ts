import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { RoundRoles } from '../../../contract/index.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/**
 * The page reads `GET /v1/board/find`, and the chip "Built, not reviewed" and the lane Doing of a task in a round were drawn from what
 * THAT answer carries. Over the real Board half (its own wiring, not a rig built by hand), with Loops saying it is on.
 */
const world = async () => {
  const rounds = implementDaemon(
    definePlugin({
      id: 'rounds',
      title: 'Rounds (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: RoundRoles }] },
    }),
    {
      build: () => ({
        hooks: {
          'board.round-roles': () => [{ id: 'rounds', item: { oneRuntime: async () => false } }],
        },
      }),
    },
  );
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), folder: '/work/f1' });
  const base = await boot({ realFerrets: { plugins: [rounds] as never, fakes: { ferrets } } });
  /** A make task standing at `stage`, written as a hand-built task (no round ever passed it). */
  const seed = async (title: string, stage: 'built' | 'work', lane: string) => {
    const made = await makeTask(base.host, { title });
    await base.store.write(made.id as never, async current => ({
      task: {
        ...(current as object),
        laneId: lane,
        // Nobody holds it: a task at work WITH an assignee is Doing by itself, whatever a round does.
        assignee: null,
        work: { kind: 'make', stage, triage: triage(), spec: APPROVED_SPEC },
      } as never,
      result: undefined,
    }));
    return made.id;
  };
  const find = async (id: string, lane: string) => {
    const project = (await base.store.get(id as never))?.projectId;
    const answered = await base.host.request('GET', '/v1/board/find', {
      headers: as('owner'),
      query: { project: String(project), lane },
    });
    expect(answered.status).toBe(200);
    return answered.json<{ tasks: { id: string; lane: string; badges?: string[] }[] }>().tasks;
  };
  return { ...base, seed, find };
};

describe('GET /v1/board/find over the real wiring', () => {
  test('answers NO chip for a task built with no loop: nobody has to review it', async () => {
    const w = await world();
    const built = await w.seed('Badge colour', 'built', 'built');
    const page = await w.find(built, 'built');
    expect(page.find(task => task.id === built)?.badges ?? []).not.toContain('not-reviewed');
    await w.host.stop();
  });

  test('answers NO chip for a task a round passed: its pass is read from the marks the real wiring keeps', async () => {
    const w = await world();
    const working = await w.seed('Header colour', 'work', 'ready');
    await w.board().work?.roundPassed(working as never, { sha: 'a'.repeat(40), specVersion: APPROVED_SPEC.version });
    const page = await w.find(working, 'ready');
    const task = page.find(each => each.id === working);
    // The pass moves nothing: the task stands where its lead left it.
    expect(task).toBeDefined();
    expect(task?.badges ?? []).not.toContain('not-reviewed');
    await w.host.stop();
  });

  test('answers a task whose round runs under Doing, and back under Ready when the run is gone', async () => {
    const w = await world();
    const working = await w.seed('Footer links', 'work', 'ready');
    expect((await w.find(working, 'ready')).map(task => task.id)).toContain(working);

    await w.board().work?.roundsRunning([working as never]);
    expect((await w.find(working, 'doing')).map(task => task.id)).toContain(working);

    await w.board().work?.roundsRunning([]);
    expect((await w.find(working, 'ready')).map(task => task.id)).toContain(working);
    await w.host.stop();
  });
});
