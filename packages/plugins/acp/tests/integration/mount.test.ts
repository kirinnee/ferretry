import { describe, expect, test } from 'bun:test';
import { Runners, type Runner } from '@ferretry/core-ferrets/contract';
import { definePort } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { AcpPort, RESTART_CUT_OFF } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { FERRET, realStart, until, world } from '../support/world.ts';

/** The plugin as the kernel mounts it: `runners:acp` through the hook, `acp` as a port, and only `env` may be spawned. */
const Probe = definePort<{ runner(): Runner }>('acp-probe');
const owner = implementDaemon(
  definePlugin({
    id: 'ferrets',
    title: 'Runner test owner',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    provides: { probe: Probe },
    hooks: { offers: [{ hook: Runners }] },
  }),
  {
    build(ctx) {
      return {
        provides: {
          probe: {
            runner() {
              const found = ctx.hooks.provider(Runners, 'acp');
              if (found === 'unavailable') throw new Error('the ACP runner is not registered');
              return found;
            },
          },
        },
      };
    },
  },
);

describe('the plugin mounted on the kernel test host', () => {
  test('registers runners:acp and provides the acp port, and a start spawns the declared env program only', async () => {
    const spawned: string[] = [];
    const host = await testHost({
      plugins: [owner, daemon],
      start(program, args) {
        spawned.push(program);
        return realStart(program, args);
      },
    });
    const runner = host.provided(Probe).runner();
    expect(runner.key).toBe('acp');
    expect(typeof host.provided(AcpPort).send).toBe('function');
    // Through the host's own spawn port (a declared program only): `sh` is not declared, so nothing starts.
    const w = await world();
    const spec = await w.spec();
    expect(await runner.start({ ...spec, command: ['sh', '-c', 'true'] })).toEqual({ ok: false, error: 'unavailable' });
    expect(spawned).toEqual([]);
    const started = await runner.start(await w.spec({ prompts: [[{ hang: true }]] }));
    expect(started.ok).toBe(true);
    expect(spawned).toEqual(['env']);
    if (!started.ok) throw new Error('start refused');
    await runner.deliver(started.value.handle, { text: 'hello' });
    // The transcript is written through the host's own state folder, and read back by the port a harness uses.
    const acp = host.provided(AcpPort);
    await until(async () => (await acp.records(FERRET, 10)).length === 2);
    expect((await acp.records(FERRET, 10))[0]).toMatchObject({ kind: 'user', text: 'hello' });
    await runner.stop(started.value.handle, 'now');
    // With the agent gone and the turn left unfinished by the stop, the newest transcript is still found by the ferret.
    expect(await acp.session(FERRET)).toBeUndefined();
    await w.done();
  });

  test('a daemon restart on the same state says the cut-off turn out loud, through the host\x27s real state folder', async () => {
    const host = await testHost({ plugins: [owner, daemon], start: (program, args) => realStart(program, args) });
    const runner = host.provided(Probe).runner();
    const w = await world();
    const started = await runner.start(await w.spec({ prompts: [[{ hang: true }]] }));
    if (!started.ok) throw new Error('start refused');
    await runner.deliver(started.value.handle, { text: 'long job' });
    await until(async () => (await host.provided(AcpPort).records(FERRET, 10)).length === 2);
    const restarted = await host.restart();
    const again = restarted.provided(Probe).runner();
    expect(await again.gone?.(FERRET)).toBe(true);
    expect(await again.interruption?.(FERRET)).toBe(RESTART_CUT_OFF);
    expect((await restarted.provided(AcpPort).records(FERRET, 10)).at(-1)).toMatchObject({
      kind: 'error',
      message: RESTART_CUT_OFF,
    });
    await runner.stop(started.value.handle, 'now');
    await w.done();
  });
});
