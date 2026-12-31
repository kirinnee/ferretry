import { expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import {
  AGENT_ORIGIN,
  FerretsPort,
  Harnesses,
  PERSON_ORIGIN,
  Runners,
  StartDecide,
  type StartDecideInput,
} from '../../../contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../contract/testing/index.ts';
import ferrets from '../../../daemon/index.ts';
import { LEAD_ENDED_GRACE_MS, START_QUEUE_JOB } from '../../../daemon/lib/ferrets/start-queue-tick.ts';

const fakePlugin = (id: string) => ({ id, title: id, version: '5.0.0', api: 5 as const, core: false, kinds: [] });

// The daemon composition: the start line is wired to the real service, the real kernel job and the machine's own hold.
const composed = async (holds: () => boolean) => {
  const heldFerrets: typeof ferrets = {
    ...ferrets,
    build: ctx =>
      ferrets.build!({
        ...ctx,
        kernel: {
          ...ctx.kernel,
          loop: {
            ...ctx.kernel.loop!,
            machineHold: () => ({ reason: 'memory', holdStarts: holds(), shedOptional: holds() }),
          },
        },
      }),
  };
  const runner = new FakeRunner();
  const host = await testHost({
    everyDirectory: true,
    plugins: [
      heldFerrets,
      implementDaemon(
        definePlugin({ ...fakePlugin('claude-code'), hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] } }),
        { build: () => ({ hooks: { 'harnesses:claude-code': new FakeHarness() } }) },
      ),
      implementDaemon(
        definePlugin({ ...fakePlugin('terminals'), hooks: { takes: [{ hook: Runners, key: 'tmux' }] } }),
        { build: () => ({ hooks: { 'runners:tmux': runner } }) },
      ),
      // Packs' answer for a helper start: yes (the lead's limit is not what this test is about).
      implementDaemon(definePlugin({ ...fakePlugin('packs'), hooks: { takes: [{ hook: StartDecide }] } }), {
        build: () => ({ hooks: { 'start.decide': async (_input: StartDecideInput) => ({ allow: true }) as never } }),
      }),
      implementDaemon(definePlugin({ ...fakePlugin('loops'), needs: { ferrets: FerretsPort } }), { build: () => ({}) }),
    ],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });
  return { host, runner };
};

test('a helper the machine cannot take waits in line, the line keeps its order when the machine opens, and one starts per look', async () => {
  let hold = true;
  const { host, runner } = await composed(() => hold);
  try {
    expect(host.jobIds()).toContain(START_QUEUE_JOB);
    const port = host.provided(FerretsPort, 'loops');
    const lead = await port.start({ folder: '/work/lead', by: 'owner' }, PERSON_ORIGIN);
    if (!lead.ok) throw new Error('the lead did not start');
    const helper = { folder: '/work/helper', by: 'ferret' as const, parent: lead.value, prompt: 'do it' };

    const first = await port.start(helper, AGENT_ORIGIN);
    const second = await port.start(helper, AGENT_ORIGIN);
    if (!first.ok || !second.ok) throw new Error('a helper was refused instead of waiting');
    expect(runner.starts).toBe(1);
    expect((await port.get(second.value))?.waiting?.condition).toBe(
      'waits for memory, 1 ahead of it, starts by itself',
    );

    await host.runJob(START_QUEUE_JOB); // the first look only rebuilds the line
    await host.runJob(START_QUEUE_JOB);
    expect(runner.starts).toBe(1);

    hold = false;
    // the machine is open, but the line is not empty: a NEW helper still waits behind both
    const third = await port.start(helper, AGENT_ORIGIN);
    if (!third.ok) throw new Error('a helper was refused instead of waiting');
    expect(runner.starts).toBe(1);

    await host.runJob(START_QUEUE_JOB);
    expect(runner.starts).toBe(2);
    expect((await port.get(first.value))?.waiting).toBeUndefined();
    // the first left the line: the second is now at its head, the third behind it
    expect((await port.get(second.value))?.waiting?.condition).toBe('waits for memory, it is next, starts by itself');
    expect((await port.get(third.value))?.waiting?.condition).toBe('waits for memory, 1 ahead of it, starts by itself');
    await host.runJob(START_QUEUE_JOB);
    await host.runJob(START_QUEUE_JOB);
    expect(runner.starts).toBe(4);
  } finally {
    await host.stop();
  }
});

test('when the lead of a waiting helper ends, the lead above has it: it keeps its place and starts; with none above it is cancelled', async () => {
  let hold = false;
  const { host, runner } = await composed(() => hold);
  try {
    const port = host.provided(FerretsPort, 'loops');
    const top = await port.start({ folder: '/work/top', by: 'owner' }, PERSON_ORIGIN);
    if (!top.ok) throw new Error('the top lead did not start');
    const lead = await port.start({ folder: '/work/lead', by: 'ferret', parent: top.value }, AGENT_ORIGIN);
    if (!lead.ok) throw new Error('the lead did not start');
    hold = true;
    const helper = { folder: '/work/helper', by: 'ferret' as const, prompt: 'do it' };
    const first = await port.start({ ...helper, parent: lead.value }, AGENT_ORIGIN);
    const second = await port.start({ ...helper, parent: top.value }, AGENT_ORIGIN);
    if (!first.ok || !second.ok) throw new Error('a helper was refused instead of waiting');
    await host.runJob(START_QUEUE_JOB);

    await port.stop(lead.value, 'now', 'over');
    await host.runJob(START_QUEUE_JOB);
    await host.clock.advance(LEAD_ENDED_GRACE_MS + 1_000);
    await host.runJob(START_QUEUE_JOB);
    expect(await port.get(first.value)).toMatchObject({ state: 'starting', parent: top.value });
    expect((await port.get(first.value))?.waiting?.condition).toBe('waits for memory, it is next, starts by itself');

    const before = runner.starts;
    hold = false;
    await host.runJob(START_QUEUE_JOB);
    expect(runner.starts).toBe(before + 1);
    expect((await port.get(first.value))?.parent).toBe(top.value);
    expect((await port.get(first.value))?.waiting).toBeUndefined();

    hold = true;
    await port.stop(top.value, 'now', 'over');
    await host.runJob(START_QUEUE_JOB);
    await host.clock.advance(LEAD_ENDED_GRACE_MS + 1_000);
    await host.runJob(START_QUEUE_JOB);
    expect((await port.get(second.value))?.state).toBe('stopped');
  } finally {
    await host.stop();
  }
});
