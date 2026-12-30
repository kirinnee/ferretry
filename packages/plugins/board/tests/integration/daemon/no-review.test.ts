import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { RoundRoles } from '../../../contract/index.ts';
import { REVIEWS } from '../../../contract/reviews-file.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/**
 * A task nobody else has looked at does not stand before a locked door: its lead moves it, and the story says what was missing. Over the real Board half, with whoever runs the rounds saying how many runtimes there are.
 */
const TOPIC = { ferret: 'f1', id: 'A7' };

const world = async () => {
  // Loops is on and could review: it changes nothing for a task no loop took.
  const rounds = implementDaemon(
    definePlugin({
      ...{ id: 'rounds', title: 'Rounds (fake)', version: '5.0.0', api: 5, core: false, kinds: [] },
      hooks: { takes: [{ hook: RoundRoles }] },
    }),
    {
      build: () => ({
        hooks: { 'board.round-roles': () => [{ id: 'rounds', item: { oneRuntime: async () => false } }] },
      }),
    },
  );
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), folder: '/work/f1' });
  const head = { sha: 'a'.repeat(40) };
  const base = await boot({
    store: new StubAsksV2Store(),
    through: withAgendas,
    realFerrets: { plugins: [rounds] as never, fakes: { ferrets } },
    // A git with one commit since the task began.
    spawn: (_program, args) => {
      const said = (stdout: string, exitCode = 0) => ({ stdout, stderr: '', exitCode, signal: null });
      if (args.includes('--is-inside-work-tree')) return said('true\n');
      if (args.includes('--show-prefix')) return said('\n');
      if (args.includes('-g')) {
        const now = String(Math.floor(Date.now() / 1000) + 60);
        return said(`${head.sha}\0HEAD@{${now}}\0commit: the change\0${now}\n`);
      }
      if (args.includes('for-each-ref')) return said('refs/heads/main\n');
      if (args.includes('rev-list')) return said(`${head.sha}\n`);
      if (args.includes('diff')) return said('3\t1\tsrc/badge.ts\0');
      return said(args.includes('HEAD') ? `${head.sha}\n` : '');
    },
  });
  const made = await makeTask(base.host, { title: 'Change the paint price' });
  await base.store.write(made.id as never, async current => ({
    task: {
      ...(current as object),
      laneId: 'doing',
      work: { kind: 'make', stage: 'work', topic: TOPIC, triage: triage(), spec: APPROVED_SPEC },
    } as never,
    result: undefined,
  }));
  const build = async () =>
    await base.host.request('POST', `/v1/board/tasks/${made.id}/stage`, {
      body: { stage: 'built', reason: 'it is done' },
      headers: as('ferret:f1'),
    });
  const items = () => base.everyAsk().filter(ask => ask.raiseKey?.startsWith('board.no-review:'));
  const task = async () => await base.store.get(made.id as never);
  /** The owner wants it otherwise: its ferret puts the task back at its plan, the one way there is from built, and the owner says yes to the same plan again. */
  const back = async () => {
    const post = async (path: string, body: object, who: string) => {
      const sent = await base.host.request('POST', `/v1/board/tasks/${made.id}/${path}`, { body, headers: as(who) });
      expect(sent.status, String(sent.body)).toBe(200);
    };
    await post('stage', { stage: 'spec', reason: 'the wrong price' }, 'ferret:f1');
    await post('spec/approve', { version: 1 }, 'owner');
    expect((await task())?.work.stage).toBe('work');
    expect((await task())?.work.spec?.version).toBe(1);
  };
  return { ...base, id: made.id, head, build, items, task, back };
};

describe('a task of the four, with Loops on and no loop on it', () => {
  const story = async (w: Awaited<ReturnType<typeof world>>) => JSON.stringify((await w.task())?.history);

  test('its lead builds it, no item is raised, and the story says that nobody else looked', async () => {
    const w = await world();
    const built = await w.build();
    expect(built.status, String(built.body)).toBe(200);
    expect(built.body).toContain('Moved without a look by anybody else.');
    expect((await w.task())?.work.stage).toBe('built');
    expect(await story(w)).toContain('moved without a look by anybody else');
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('what a loop passed is built without that line; sent back with the same plan, that old pass says nothing of the new work', async () => {
    const w = await world();
    w.host.state('board').plant(
      REVIEWS as never,
      JSON.stringify({
        format: 1,
        tasks: { [w.id]: { specVersion: 1, sha: 'a'.repeat(40), at: '2020-01-01T00:00:00.000Z' } },
      }),
    );
    const passed = await w.build();
    expect(passed.status, String(passed.body)).toBe(200);
    expect(passed.body).not.toContain('Moved without');

    await w.back();
    w.head.sha = 'c'.repeat(40);
    expect((await w.build()).body).toContain('Moved without a look by anybody else.');
    expect((await w.task())?.work.stage).toBe('built');
    await w.host.stop();
  });

  test('a ferret that may not move the task moves nothing', async () => {
    const w = await world();
    const refused = await w.host.request('POST', `/v1/board/tasks/${w.id}/stage`, {
      body: { stage: 'built', reason: 'not mine' },
      headers: as('ferret:stranger'),
    });
    expect(refused.status).toBe(403);
    expect((await w.task())?.work.stage).toBe('work');
    await w.host.stop();
  });
});
