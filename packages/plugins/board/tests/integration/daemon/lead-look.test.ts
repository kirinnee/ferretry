import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { Instant } from '@ferretry/std';
import { RoundRoles } from '../../../contract/index.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/**
 * A helper's task on a machine with one runtime, over the real Board half: its lead is asked to look at it, and the owner only when
 * the plan speaks of something that is not left to a lead, the lead passes it on, or nobody above is there. Git and whoever runs the rounds are made up.
 */
const LEAD = ferretId('f1');
const HELPER = ferretId('h1');
const FOLDER = '/work/f1';
const TOPIC = { ferret: 'f1', id: 'A7' };
const SHA = 'a'.repeat(40);

const world = async (goal = 'The badge is green.') => {
  const plan = `## Goal\n\n${goal}\n`;
  const machine = { oneRuntime: true, sha: SHA, mailbox: true };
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
          'board.round-roles': () => [
            { id: 'rounds', item: { liveRoles: async () => [], oneRuntime: async () => machine.oneRuntime } },
          ],
        },
      }),
    },
  );
  const ferrets = new FakeFerrets();
  ferrets.add({ id: LEAD, name: 'nova', folder: FOLDER });
  ferrets.add({ id: HELPER, name: 'willow', parent: LEAD, folder: FOLDER });
  const time = { now: () => '2026-11-06T09:00:00.000Z' as Instant };
  const talk = fakeConversation({ now: () => time.now() });
  const base = await boot({
    store: new StubAsksV2Store(),
    through: withAgendas,
    uses: {
      conversation: {
        ...talk,
        send: async (...sent: Parameters<typeof talk.send>) =>
          machine.mailbox
            ? await talk.send(...sent)
            : { ok: false, error: { code: 'unavailable', message: 'it is starting' } },
      } as typeof talk,
    },
    realFerrets: { plugins: [rounds] as never, fakes: { ferrets } },
    spawn: (_program, args) => {
      const said = (stdout: string) => ({ stdout, stderr: '', exitCode: 0, signal: null });
      if (args.includes('--is-inside-work-tree')) return said('true\n');
      if (args.includes('--show-prefix')) return said('\n');
      if (args.includes('-g')) {
        const now = String(Math.floor(Date.now() / 1000) + 60);
        return said(`${machine.sha}\0HEAD@{${now}}\0commit: the change\0${now}\n`);
      }
      if (args.includes('for-each-ref')) return said('refs/heads/main\n');
      if (args.includes('rev-list')) return said(`${machine.sha}\n`);
      if (args.includes('diff')) return said('3\t1\tsrc/badge.ts\0');
      return said(args.includes('HEAD') ? `${machine.sha}\n` : '');
    },
  });
  time.now = () => base.host.clock.now();
  const put = async (id: string, change: Record<string, unknown>) =>
    await base.store.write(id as never, async current => ({
      task: { ...(current as object), ...change } as never,
      result: undefined,
    }));
  const work = (stage: string) => ({
    kind: 'make',
    stage,
    topic: TOPIC,
    triage: triage(),
    spec: { ...APPROVED_SPEC, markdown: plan, bytes: Buffer.byteLength(plan) },
  });
  const top = await makeTask(base.host, { title: 'The shop page' });
  await put(top.id, { laneId: 'doing', work: work('work') });
  const part = await makeTask(base.host);
  await put(part.id, { laneId: 'doing', work: work('work'), parent: { id: top.id }, assignee: HELPER });
  const built = async (who: string, id = part.id, reason = 'it is done') =>
    await base.host.request('POST', `/v1/board/tasks/${id}/stage`, {
      body: { stage: 'built', reason },
      headers: as(who),
    });
  const read = async (ferret = LEAD) => (await talk.sends(ferret)).sends.map(sent => sent.message);
  const items = () => base.everyAsk().filter(ask => ask.raiseKey?.startsWith('board.no-review:'));
  const task = async (id = part.id) => await base.store.get(id as never);
  const sweep = async () => await base.jobs.get('board-sweep')?.run(new AbortController().signal);
  return { ...base, machine, ferrets, top: top.id, part: part.id, built, read, items, task, sweep };
};

describe('a helper’s task no review can run for', () => {
  test('its lead is asked, the owner is not, and the lead’s word builds it as looked at', async () => {
    const w = await world();
    const refused = await w.built('ferret:h1');
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('its lead nova is asked to look at it');
    await w.built('ferret:h1');
    expect(w.items()).toHaveLength(0);
    const asked = (await w.read()).filter(text => text.includes(`Look at &${w.part} yourself`));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('It changed 4 lines in 1 file');

    const answer = await w.built('ferret:f1', w.part, 'the badge is green on the page');
    expect(`${String(answer.status)} ${answer.body}`).toStartWith('200');
    const built = await w.task();
    expect(built?.work.stage).toBe('built');
    const move = built?.history.findLast(event => event.type === 'staged');
    expect(move).toMatchObject({ to: 'built', actor: { kind: 'ferret', ferret: 'f1' } });
    expect(JSON.stringify(move)).toContain('looked at by its lead, not reviewed');
    expect(w.items()).toHaveLength(0);

    // The owner reads it once, at the task he knows.
    await w.built('ferret:f1', w.top);
    expect(w.items()).toHaveLength(1);
    expect(w.items()[0]?.title).toBe('Built, not reviewed: The shop page');
    expect(w.items()[0]?.context).toContain('1 task under it was looked at by its lead only, not reviewed.');
    await w.host.stop();
  });

  test('a message the lead never got asks nobody: its helper says it again, and nothing says that somebody was asked', async () => {
    const w = await world();
    w.machine.mailbox = false;
    const refused = await w.built('ferret:h1');
    expect(refused.status).toBe(503);
    expect(refused.body).toContain('nobody could be asked about it yet');
    expect(JSON.stringify((await w.task())?.history)).not.toContain('is asked to look at it');
    w.machine.mailbox = true;
    expect((await w.built('ferret:h1')).body).toContain('its lead nova is asked to look at it');
    expect((await w.read()).filter(text => text.includes('yourself'))).toHaveLength(1);
    await w.host.stop();
  });

  test('the lead’s word is for the commit it was asked about: newer work is refused once, then built at it', async () => {
    const w = await world();
    await w.built('ferret:h1');
    w.machine.sha = 'b'.repeat(40);
    const early = await w.built('ferret:f1');
    expect(early.status).toBe(409);
    expect(early.body).toContain('changed after you were asked');
    expect((await w.task())?.work.stage).toBe('work');
    expect((await w.built('ferret:f1')).status).toBe(200);
    expect(JSON.stringify((await w.task())?.history)).toContain('not reviewed (');
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('a plan that speaks of the sign-in is the owner’s, whoever says built, under the title he knows', async () => {
    const w = await world('The login page remembers the name.');
    for (const who of ['ferret:f1', 'ferret:h1']) {
      const refused = await w.built(who, w.part, 'no review can run here and it is harmless');
      expect(`${String(refused.status)} ${refused.body}`).toStartWith('409');
      expect(refused.body).toContain('The owner gets an item');
    }
    expect((await w.task())?.work.stage).toBe('work');
    expect(w.items()).toHaveLength(1);
    const [item] = w.items();
    expect(item?.title).toBe('Built, not reviewed: The shop page');
    expect(item?.why).toContain('Its ferret says a part of it is built; nobody else has looked');
    expect(item?.context).toContain('- The part: “Badge colour”.');
    expect(item?.context).toContain('Its plan speaks of sign-in, money, stored data');
    await w.host.stop();
  });

  test('what the lead finds in the difference it passes on, and from then on the question is the owner’s', async () => {
    const w = await world();
    await w.built('ferret:h1');
    const passed = await w.built('ferret:f1', w.part, 'for the owner: it changes who may sign in');
    expect(`${String(passed.status)} ${passed.body}`).toStartWith('409');
    expect(passed.body).toContain('The owner gets an item');
    expect(w.items()[0]?.context).toContain('nova looked at it and passes it on to you: it changes who may sign in');
    expect((await w.built('ferret:f1')).status).toBe(409);
    expect((await w.task())?.work.stage).toBe('work');
    expect(w.items()).toHaveLength(1);
    await w.host.stop();
  });

  test('a lead that ends before it looked does not hold the question: the owner has it, with why', async () => {
    const w = await world();
    await w.built('ferret:h1');
    await w.sweep();
    expect(w.items()).toHaveLength(0);
    w.ferrets.setState(LEAD, 'stopped');
    await w.sweep();
    await w.sweep();
    expect(w.items()).toHaveLength(1);
    expect(w.items()[0]?.context).toContain('Nobody above it can answer: nova has ended.');
    await w.host.stop();
  });

  test('while the records of the ferrets are still being read nobody is asked and nobody is passed over', async () => {
    const w = await world();
    w.ferrets.setState(LEAD, 'stopped');
    const whole = { rosterComplete: async () => false };
    Object.assign(w.ferrets, whole);
    const refused = await w.built('ferret:h1');
    expect(refused.status).toBe(503);
    expect(refused.body).toContain('nobody could be asked about it yet');
    Object.assign(w.ferrets, {
      rosterComplete: async () => {
        throw new Error('the records cannot be read');
      },
    });
    expect((await w.built('ferret:h1')).status).toBe(503);
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('with a second runtime a lead’s word builds nothing: the rounds do', async () => {
    const w = await world();
    w.machine.oneRuntime = false;
    const refused = await w.built('ferret:f1');
    expect(refused.status).toBe(409);
    expect(refused.body).toContain(`fy round start ${w.part}`);
    expect((await w.task())?.work.stage).toBe('work');
    await w.host.stop();
  });
});
