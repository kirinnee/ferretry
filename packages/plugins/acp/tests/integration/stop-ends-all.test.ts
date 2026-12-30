import { afterEach, describe, expect, test } from 'bun:test';
import type { AcpDeps } from '../../daemon/runner.ts';
import { FakeHeldPipes } from '../support/held-pipes.ts';
import { MemoryRunJournals } from '../support/run-journal-memory.ts';
import { FERRET, type World, world } from '../support/world.ts';

/**
 * A STOP ENDS ALL AN AGENT STARTED. One runner starts every agent that speaks over a pipe, so one rule holds for each of them: it says when an
 * agent began, and it ends the agent INSIDE Terminals' end, which ends the rest. What that end does is Terminals' own test.
 */
const worlds: World[] = [];
afterEach(async () => {
  for (const made of worlds.splice(0)) await made.done();
});

async function open(held: boolean) {
  const said: string[] = [];
  const state = { fails: false };
  const pipes = new FakeHeldPipes();
  const journals = new MemoryRunJournals();
  const ends: NonNullable<AcpDeps['ends']> = {
    began: async (ferret, { pid, command }) =>
      void said.push(`began ${ferret} ${pid > 1 ? 'pid' : 'none'} ${command?.[0] ?? 'as recorded'}`),
    end: async (ferret, endAgent) => {
      said.push(`end ${ferret}`);
      await endAgent();
      if (state.fails) throw new Error('pid 12 still runs');
      said.push('all ended');
    },
    noteStarted: async ferret => void said.push(`noted ${ferret}`),
  };
  const w = await world(
    ...([undefined, [], undefined, false, undefined] as const),
    held ? { pipes: () => pipes, journals } : undefined,
    undefined,
    ends,
  );
  worlds.push(w);
  return { w, said, state, pipes };
}
const start = async (w: World, harness = 'fake-acp') => {
  const started = await w.runner.start({ ...(await w.spec()), harness });
  if (!started.ok) throw new Error(`${started.error} ${w.logLines()}`);
  return started.value.handle;
};

describe.each([
  ['held in a holder of its own', true],
  ['a child of the daemon', false],
] as const)('an agent %s', (_name, held) => {
  test.each(['antigravity', 'copilot', 'kiro', 'opencode', 'dsh', 'ferretry-strict', 'ferretry-free'])(
    'a stop of %s ends the agent inside the end of all it started',
    async harness => {
      const { w, said } = await open(held);
      const handle = await start(w, harness);
      await w.runner.stop(handle, 'now', FERRET);
      expect(said).toEqual([`began ${FERRET} pid env`, `end ${FERRET}`, 'all ended']);
      expect(await w.runner.alive(handle, FERRET)).toBe(false);
    },
  );

  test('what it started is noted through the same end, and nothing ends', async () => {
    const { w, said } = await open(held);
    const handle = await start(w);
    await w.runner.noteStarted(FERRET);
    expect(said.slice(1)).toEqual([`noted ${FERRET}`]);
    expect(await w.runner.alive(handle, FERRET)).toBe(true);
  });

  test('what still runs is said, and a second stop goes on with it', async () => {
    const { w, said, state } = await open(held);
    const handle = await start(w);
    state.fails = true;
    await expect(w.runner.stop(handle, 'polite', FERRET)).rejects.toThrow('pid 12 still runs');
    state.fails = false;
    await w.runner.stop(handle, 'polite', FERRET);
    expect(said.slice(1)).toEqual([`end ${FERRET}`, `end ${FERRET}`, 'all ended']);
  });

  test('a stop that names another ferret ends nothing', async () => {
    const { w, said } = await open(held);
    const handle = await start(w);
    await w.runner.stop(handle, 'now', 'f-another' as never);
    expect(said).toHaveLength(1);
    await w.runner.stop(handle, 'now', FERRET);
  });
});

describe('a start that does not come up', () => {
  test('ends what the agent had started already, and is a failed start and nothing more', async () => {
    const { w, said, state } = await open(false);
    expect(await w.runner.start(await w.spec({ newError: true }))).toEqual({ ok: false, error: 'failed' });
    expect(said).toEqual([`began ${FERRET} pid env`, `end ${FERRET}`, 'all ended']);
    state.fails = true;
    expect(await w.runner.start(await w.spec({ newError: true }))).toEqual({ ok: false, error: 'failed' });
    expect(w.logLines()).toContain('not all that an ACP agent started was ended with it');
  });
});

describe('after a restart of the daemon', () => {
  test('a held agent that is joined again is named again, with the group on record, and its stop ends all', async () => {
    const { w, said } = await open(true);
    const handle = await start(w);
    await w.runner.shutdown();
    const next = w.restarted();
    next.boot();
    await next.stop(handle, 'now', FERRET);
    expect(said.slice(1)).toEqual([`began ${FERRET} pid as recorded`, `end ${FERRET}`, 'all ended']);
  });

  test('an agent that ended while no daemon looked: its stop still ends what it left', async () => {
    const { w, said } = await open(false);
    const handle = await start(w);
    await w.runner.shutdown();
    said.length = 0;
    const next = w.restarted();
    await next.stop(handle, 'now', 'f-another' as never);
    await next.stop('%7' as never, 'now', FERRET);
    expect(said).toEqual([]);
    await next.stop(handle, 'now', FERRET);
    expect(said).toEqual([`end ${FERRET}`, 'all ended']);
  });

  test('an old handle ends nothing of the agent that runs now', async () => {
    const { w, said } = await open(false);
    const handle = await start(w);
    said.length = 0;
    await w.runner.stop(`acp:${FERRET}:1:1` as never, 'now', FERRET);
    expect(said).toEqual([]);
    await w.runner.stop(handle, 'now', FERRET);
  });

  test('an agent that cannot be proved ended: the stop says so, and the next one tries again', async () => {
    const { w, pipes } = await open(true);
    const handle = await start(w);
    await w.runner.shutdown();
    pipes.unreadable = true;
    const next = w.restarted();
    next.boot();
    await expect(next.stop(handle, 'now', FERRET)).rejects.toThrow('could not be proved ended');
    expect(await next.gone(FERRET)).toBe(false);
    pipes.unreadable = false;
    await next.stop(handle, 'now', FERRET);
    expect(await next.gone(FERRET)).toBe(true);
  });
});
