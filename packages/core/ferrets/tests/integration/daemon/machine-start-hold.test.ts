import { expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import {
  AGENT_ORIGIN,
  DAEMON_ORIGIN,
  PERSON_ORIGIN,
  FerretsPort,
  Harnesses,
  Runners,
} from '../../../contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../contract/testing/index.ts';
import ferrets from '../../../daemon/index.ts';

const fakePlugin = (id: string) => ({ id, title: id, version: '5.0.0', api: 5 as const, core: false, kinds: [] });
test('daemon composition binds the shared hold for in-process starts and request-id retries', async () => {
  let hold = true;
  let reads = 0;
  const heldFerrets: typeof ferrets = {
    ...ferrets,
    build: ctx =>
      ferrets.build!({
        ...ctx,
        kernel: {
          ...ctx.kernel,
          loop: {
            ...ctx.kernel.loop!,
            machineHold: () => {
              reads++;
              return { reason: 'disk', holdStarts: hold, shedOptional: hold };
            },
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
      implementDaemon(definePlugin({ ...fakePlugin('loops'), needs: { ferrets: FerretsPort } }), { build: () => ({}) }),
    ],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });
  try {
    const port = host.provided(FerretsPort, 'loops');
    const request = { folder: '/work/loop', by: 'loop' as const };
    const call = { requestId: 'machine-held-retry' };
    expect(await port.start(request, AGENT_ORIGIN, call)).toMatchObject({
      ok: false,
      error: { code: 'runner_unavailable' },
    });
    expect(runner.starts).toBe(0);
    expect(await port.list()).toHaveLength(0);
    expect(await port.start(request, DAEMON_ORIGIN)).toMatchObject({
      ok: false,
      error: { code: 'runner_unavailable' },
    });
    expect((await port.start(request, PERSON_ORIGIN)).ok).toBe(true);
    hold = false;
    const started = await port.start(request, AGENT_ORIGIN, call);
    expect(started.ok).toBe(true);
    hold = true;
    const before = reads;
    expect(await port.start(request, AGENT_ORIGIN, call)).toEqual(started);
    expect(reads).toBe(before);
    expect(runner.starts).toBe(2);
  } finally {
    await host.stop();
  }
});
