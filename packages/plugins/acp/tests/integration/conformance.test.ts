import { afterAll } from 'bun:test';
import { runnerConformance, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { type World, world } from '../support/world.ts';

/** `runners:acp` held to the same suite `runners:tmux` is, over a real child on the fake ACP agent. */
const worlds: World[] = [];
afterAll(async () => {
  for (const made of worlds) await made.done();
});

runnerConformance('acp', async () => {
  const w = await world();
  worlds.push(w);
  const hanging = { prompts: [[{ hang: true }], [{ hang: true }], [{ hang: true }]] };
  const spec = await w.spec(hanging);
  return {
    runner: w.runner,
    spec,
    async adoptable() {
      const other = await w.runner.start({ ...(await w.spec(hanging)), ferret: ferretId('f-acp-other') });
      if (!other.ok) throw new Error('start refused');
      return other.value.handle;
    },
    starts: () => w.started().length,
    stopPane: {
      // "Showing active work" is a prompt in flight: the fake agent hangs on every prompt until it is cancelled.
      async working(handle: RunnerHandle, working: boolean) {
        const look = await w.runner.look(handle);
        if (working && look?.working !== true) await w.runner.deliver(handle, { text: 'work' });
        if (!working && look?.working === true) await w.runner.signal(handle, 'interrupt');
      },
      // Every key the pane received: the protocol's one stop is `session/cancel`, spoken for the harness's `Escape`.
      async keys() {
        await new Promise(resolve => setTimeout(resolve, 150));
        return (await w.methods()).filter(method => method === 'session/cancel').map(() => 'Escape');
      },
    },
  };
});
