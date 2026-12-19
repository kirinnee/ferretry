import { afterEach, describe, expect, test } from 'bun:test';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { ok } from '@ferretry/std';
import { MAX_COUNT } from '../../contract/index.ts';
import { FERRET, TRUSTED, until, type Script, type World, world } from '../support/world.ts';

/** What the first harness on the runner (dsh) needed of it: variables a command may set, and Opus's four D1 notes. */
const worlds: World[] = [];
const handles: [World, RunnerHandle][] = [];
const open = async (mcp?: Parameters<typeof world>[0]): Promise<World> => {
  const made = await world(mcp);
  worlds.push(made);
  return made;
};
afterEach(async () => {
  for (const [made, handle] of handles.splice(0)) await made.runner.stop(handle, 'now').catch(() => undefined);
  for (const made of worlds.splice(0)) {
    for (const pid of made.pids()) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
    await made.done();
  }
});
async function started(w: World, script: Script = {}) {
  const result = await w.runner.start(await w.spec(script));
  if (!result.ok) throw new Error(`start refused: ${result.error}\n${w.logLines()}`);
  handles.push([w, result.value.handle]);
  return result.value;
}

describe('variables a command may set', () => {
  const command = (...assignments: string[]) => [
    'env',
    ...assignments,
    process.execPath,
    TRUSTED[1] as string,
    '--profile',
    'acp',
  ];

  test('a registered name starts the agent with the assignment in its command', async () => {
    const w = await open();
    w.runner.trustEnvironment(['AGENT_HOME']);
    const result = await w.runner.start(await w.spec({}, {}, command('AGENT_HOME=/tmp/agent-home')));
    if (!result.ok) throw new Error(w.logLines());
    handles.push([w, result.value.handle]);
    expect(w.started()[0]).toContain('AGENT_HOME=/tmp/agent-home');
  });

  test('a name nobody registered is refused and nothing starts', async () => {
    const w = await open();
    w.runner.trustEnvironment(['AGENT_HOME']);
    expect(await w.runner.start(await w.spec({}, {}, command('OTHER_HOME=/tmp/x')))).toEqual({
      ok: false,
      error: 'failed',
    });
    expect(w.started()).toEqual([]);
    expect(w.logLines()).toContain('sets a variable no harness registered');
  });

  test.each([
    'NODE_OPTIONS',
    'NODE_PATH',
    'PATH',
    'LD_PRELOAD',
    'DYLD_INSERT_LIBRARIES',
    'BUN_INSPECT',
    'NPM_CONFIG_PREFIX',
    'BASH_ENV',
    '1BAD',
    'with-dash',
  ])('registering %s is refused, because it changes what a runtime loads or opens', async name => {
    const w = await open();
    expect(() => w.runner.trustEnvironment([name])).toThrow('a registered variable');
    // Even if it were listed, the guard never lets it into a command.
    expect(await w.runner.start(await w.spec({}, {}, command(`${name}=--inspect=0.0.0.0:9229`)))).toEqual({
      ok: false,
      error: 'failed',
    });
    expect(w.started()).toEqual([]);
  });

  test('a value with a line break or NUL is not an assignment at all', async () => {
    const w = await open();
    w.runner.trustEnvironment(['AGENT_HOME']);
    expect(await w.runner.start(await w.spec({}, {}, command('AGENT_HOME=/a\nb')))).toEqual({
      ok: false,
      error: 'failed',
    });
    expect(w.started()).toEqual([]);
  });
});

describe('D1 note 1: nothing is spawned once shutdown began', () => {
  test('a start still opening its MCP servers when shutdown runs spawns no child', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const w = await open(async servers => {
      await gate;
      return ok(servers);
    });
    const pending = w.runner.start(await w.spec());
    await Bun.sleep(30);
    await w.runner.shutdown();
    release();
    expect(await pending).toEqual({ ok: false, error: 'unavailable' });
    expect(w.started()).toEqual([]);
    expect(w.logLines()).toContain('the daemon is stopping');
  });
});

describe('D1 note 4: an idle chat does not list its transcripts twice a second', () => {
  test('the cut-off sentence is read from the transcript once inside its window, and again after it', async () => {
    const w = await open();
    let reads = 0;
    const latest = w.transcripts.latest.bind(w.transcripts);
    w.transcripts.latest = async ferret => {
      reads += 1;
      return await latest(ferret);
    };
    await w.runner.interrupted(FERRET);
    await w.runner.interrupted(FERRET);
    await w.runner.interrupted(FERRET);
    expect(reads).toBe(1);
  });
});

describe('D1 note 3: numbers an agent picks are bounded, never stored as sent', () => {
  test('a huge, fractional or negative count reads as the nearest whole number inside 0..MAX_COUNT', async () => {
    const w = await open();
    await started(w, {
      prompts: [
        [
          { update: { sessionUpdate: 'usage_update', used: 1e300, size: 5.9 } },
          { update: { sessionUpdate: 'usage_update', used: 0, size: 12 } },
          { end: 'end_turn', usage: { inputTokens: 1e300, outputTokens: 2.7 } },
        ],
      ],
    });
    expect(await w.runner.send(FERRET, 'go')).toBe('handed');
    await until(async () => (await w.records()).some(record => record.kind === 'turn' && record.state === 'completed'));
    const usage = (await w.records()).flatMap(record => (record.kind === 'usage' ? [record] : []));
    expect(usage).toContainEqual(expect.objectContaining({ used: MAX_COUNT, size: 5 }));
    expect(usage).toContainEqual(expect.objectContaining({ inputTokens: MAX_COUNT, outputTokens: 2 }));
    for (const record of usage)
      for (const value of [record.used, record.size, record.inputTokens, record.outputTokens]) {
        if (value !== undefined) expect(value).toBeLessThanOrEqual(MAX_COUNT);
      }
  });
});
