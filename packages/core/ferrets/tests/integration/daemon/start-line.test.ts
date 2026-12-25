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
import { START_QUEUE_JOB } from '../../../daemon/lib/ferrets/start-queue-tick.ts';

const fakePlugin = (id: string) => ({ id, title: id, version: '5.0.0', api: 5 as const, core: false, kinds: [] });

// The daemon composition: the start line is wired to the real service, the real kernel job and the machine's own hold.
test('a helper the machine cannot take waits in line, the line keeps its order when the machine opens, and one starts per look', async () => {
  let hold = true;
  const heldFerrets: typeof ferrets = {
    ...ferrets,
    build: ctx =>
      ferrets.build!({
        ...ctx,
        kernel: {
          ...ctx.kernel,
          loop: {
            ...ctx.kernel.loop!,
            machineHold: () => ({ reason: 'memory', holdStarts: hold, shedOptional: hold }),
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
