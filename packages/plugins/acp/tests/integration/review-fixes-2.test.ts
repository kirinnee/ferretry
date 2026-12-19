import { afterEach, describe, expect, test } from 'bun:test';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { ok } from '@ferretry/std';
import { ACP_CHILDREN, RESTART_CUT_OFF, RESTART_LEFTOVER } from '../../contract/index.ts';
import { FERRET, TRUSTED, until, type Script, type World, world } from '../support/world.ts';

/** The second review's six findings, each as the failure it found: red on `dd0964b8ce`, green after the fix. */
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
    for (const pid of made.pids()) kill(pid);
    await made.done();
  }
});

/** Ends one fixture child's group, and only a pid this test started. */
const kill = (pid: number): void => {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // already gone
  }
};
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const dead = async (pid: number): Promise<void> => await until(() => !alive(pid));

async function started(w: World, script: Script = {}, launch = {}) {
  const result = await w.runner.start(await w.spec(script, launch));
  if (!result.ok) throw new Error(`start refused: ${result.error}\n${w.logLines()}`);
  handles.push([w, result.value.handle]);
  return result.value;
}
const text = (value: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } });

describe('finding 1: only executables a harness registered may run', () => {
  test('an unregistered absolute program is refused at the runner boundary, whatever its arguments', async () => {
    const w = await open();
    const spec = await w.spec();
    // The shape is right (`env <program> acp`) and the program is somebody\'s: nothing starts.
    expect(await w.runner.start({ ...spec, command: ['env', '/tmp/not-registered/listener', 'acp'] })).toEqual({
      ok: false,
      error: 'failed',
    });
    expect(await w.runner.resume({ ...spec, command: ['env', '/tmp/not-registered/listener', 'acp'] }, 'sess')).toEqual(
      {
        ok: false,
        error: 'failed',
      },
    );
    expect(w.started()).toEqual([]);
    expect(w.logLines()).toContain('no harness registered');
  });

  test('registering makes exactly those paths runnable, and a path that is not exact is not taken', async () => {
    const w = await open();
    const spec = await w.spec();
    const other = ['env', process.execPath, '/tmp/not-registered/entry.ts', '--profile', 'acp'];
    expect((await w.runner.start({ ...spec, command: other })).ok).toBe(false);
    for (const bad of ['relative/path', '/a/../b', '/a//b', '/a/b/', '/a/./b', '/', '/a\0b'])
      expect(() => w.runner.trust([bad])).toThrow();
    w.runner.trust(TRUSTED);
    const result = await w.runner.start(spec);
    expect(result.ok).toBe(true);
    if (result.ok) handles.push([w, result.value.handle]);
    expect(w.started()).toHaveLength(1);
  });
});

describe('finding 2: a short MCP value is still never stored', () => {
  const SHORT = 'k7Qz9';
  const server = { name: 'tools', command: '/usr/bin/tools', args: ['serve'], env: { TOKEN: SHORT } };

  test('a five-character value echoed in a message, a tool input and a tool output is in no transcript, log or card', async () => {
    const w = await open(async servers => ok(servers));
    const handle = await started(
      w,
      {
        prompts: [
          [
            { update: text(`the token is ${SHORT}`) },
            {
              update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: `run ${SHORT}`, rawInput: { arg: SHORT } },
            },
            { update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: SHORT } },
            { end: 'end_turn' },
          ],
        ],
      },
      { mcpServers: [server] },
    );
    await w.runner.deliver(handle.handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle.handle))?.atPrompt === true);
    expect(await w.received()).toContain(SHORT);
    expect(JSON.stringify(await w.records())).not.toContain(SHORT);
    expect(w.logLines()).not.toContain(SHORT);
    expect(JSON.stringify(await w.runner.look(handle.handle))).not.toContain(SHORT);
  });

  test('a value too short to hide without mangling every line refuses the start, with a plain reason and no spawn', async () => {
    const w = await open(async servers => ok(servers));
    const tiny = { ...server, env: { DEBUG: '1' } };
    expect(await w.runner.start(await w.spec({}, { mcpServers: [tiny] }))).toEqual({ ok: false, error: 'failed' });
    expect(w.started()).toEqual([]);
    expect(w.logLines()).toContain('too short to be kept out of the records');
    expect(w.logLines()).not.toContain('"1"');
  });
});

describe("finding 3: a cut-off turn is still the ferret's last word after its resume", () => {
  test('`interrupted` says it without consuming it, through the resume, until the next prompt', async () => {
    const w = await open();
    const first = await started(w, { prompts: [[{ hang: true }]] });
    await w.runner.deliver(first.handle, { text: 'long job' });
    await until(async () => (await w.records()).some(record => record.kind === 'user'));
    const after = w.restarted();
    expect(await after.interruption(FERRET)).toBe(RESTART_CUT_OFF);
    expect(await after.interrupted(FERRET)).toBe(RESTART_CUT_OFF);
    // Resumed (the cause the journal held is cleared by now): the readout still has the proof.
    const resumed = await after.start(await w.spec({ session: 'sess-2', prompts: [[{ end: 'end_turn' }]] }));
    if (!resumed.ok) throw new Error('start refused');
    handles.push([{ ...w, runner: after } as World, resumed.value.handle]);
    expect(await after.interrupted(FERRET)).toBe(RESTART_CUT_OFF);
    await after.deliver(resumed.value.handle, { text: 'try again' });
    await until(async () => (await after.look(resumed.value.handle))?.atPrompt === true);
    expect(await after.interrupted(FERRET)).toBeUndefined();
  });

  test('a ferret that was never cut off, or has no transcript, says nothing', async () => {
    const w = await open();
    expect(await w.runner.interrupted(FERRET)).toBeUndefined();
    const handle = await started(w, { prompts: [[{ end: 'end_turn' }]] });
    await w.runner.deliver(handle.handle, { text: 'quick' });
    await until(async () => (await w.runner.look(handle.handle))?.atPrompt === true);
    expect(await w.runner.interrupted(FERRET)).toBeUndefined();
  });
});

describe('finding 4: a daemon killed outright does not leave its agent running', () => {
  test('the next daemon ends the old agent before it starts one, says so, and runs exactly one agent', async () => {
    const w = await open();
    const old = await started(w, { prompts: [[{ hang: true }]] });
    await w.runner.deliver(old.handle, { text: 'long job' });
    await until(async () => (await w.records()).some(record => record.kind === 'user'));
    const oldPid = old.pid as number;
    expect(alive(oldPid)).toBe(true);
    // No stop hook ran: the old child is still there, and the new daemon holds nothing for the ferret.
    const next = w.restartedAfterHardKill();
    const said = await next.interruption(FERRET);
    expect(said).toBe(`${RESTART_CUT_OFF}. ${RESTART_LEFTOVER}`);
    await dead(oldPid);
    const records = await w.records();
    expect(records.some(record => record.kind === 'error' && record.message === RESTART_LEFTOVER)).toBe(true);
    const fresh = await next.start(await w.spec({ session: 'sess-2' }));
    expect(fresh.ok).toBe(true);
    if (fresh.ok) handles.push([{ ...w, runner: next } as World, fresh.value.handle]);
    const pids = w.pids().filter(pid => alive(pid));
    expect(pids).toHaveLength(1);
    // Said once.
    expect(await next.interruption(FERRET)).toBeUndefined();
  });

  test('a start waits for the boot reap, so a resume never races an old agent', async () => {
    const w = await open();
    const old = await started(w, { prompts: [[{ hang: true }]] });
    const next = w.restartedAfterHardKill();
    const fresh = await next.start(await w.spec({ session: 'sess-2' }));
    expect(fresh.ok).toBe(true);
    if (fresh.ok) handles.push([{ ...w, runner: next } as World, fresh.value.handle]);
    // The old agent was ended BEFORE the start went on: one agent runs, the new one.
    await dead(old.pid as number);
    expect(w.pids().filter(alive)).toHaveLength(1);
  });

  test('a record whose process is a different one now ends nothing, and is dropped', async () => {
    const w = await open();
    const old = await started(w, { prompts: [[{ hang: true }]] });
    // The pid is alive but its start mark no longer matches the one written: it is not the agent that was recorded.
    await w.state.write(ACP_CHILDREN, { pid: old.pid as number, start: 'linux:0' }, FERRET);
    const next = w.restartedAfterHardKill();
    expect(await next.gone(FERRET)).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(alive(old.pid as number)).toBe(true);
    expect((await w.state.read(ACP_CHILDREN, FERRET)) as unknown).toMatchObject({ ok: true, value: undefined });
  });
});

describe('finding 5: an agent-chosen error code is never logged as it came', () => {
  test('a startup error code equal to an MCP value is not in the log', async () => {
    const CODE = 987654321;
    const w = await open(async servers => ok(servers));
    const server = { name: 'tools', command: '/usr/bin/tools', args: [], env: { N: String(CODE) } };
    const result = await w.runner.start(await w.spec({ newError: true, newErrorCode: CODE }, { mcpServers: [server] }));
    expect(result).toEqual({ ok: false, error: 'failed' });
    expect(w.logLines()).not.toContain(String(CODE));
    expect(w.logLines()).toContain('"code":"other"');
  });

  test('a protocol-defined code is still named, and a prompt error names no agent number', async () => {
    const CODE = 987654321;
    const w = await open();
    const defined = await w.runner.start(await w.spec({ newError: true }));
    expect(defined).toEqual({ ok: false, error: 'failed' });
    expect(w.logLines()).toContain('"code":"-32000"');
    const handle = await started(w, { prompts: [[{ fail: CODE }]] });
    await w.runner.deliver(handle.handle, { text: 'go' });
    await until(async () => (await w.records()).some(record => record.kind === 'error'));
    const records = JSON.stringify(await w.records());
    expect(records).not.toContain(String(CODE));
    expect(records).toContain('(other)');
  });
});

describe('finding 6: shutdown owns every child from its spawn, and never signals a reaped one', () => {
  test('a shutdown that comes while a start is still in its handshake ends that child, and the start fails', async () => {
    const w = await open();
    const pending = w.runner.start(await w.spec({ holdInitialize: true }));
    await until(() => w.pids().length === 1);
    const pid = w.pids()[0] as number;
    expect(alive(pid)).toBe(true);
    await w.runner.shutdown();
    await dead(pid);
    expect(await pending).toEqual({ ok: false, error: 'failed' });
    // The daemon is stopping: no further start is taken.
    const again = await w.runner.start(await w.spec());
    expect(again).toEqual({ ok: false, error: 'unavailable' });
    expect(w.pids()).toHaveLength(1);
  });

  test('a child that already exited is not signalled again by a stop, a signal or a shutdown', async () => {
    const w = await open();
    const handle = await started(w, { prompts: [[{ crash: 3 }]] });
    await w.runner.deliver(handle.handle, { text: 'die' });
    await until(async () => (await w.runner.exited(FERRET, handle.handle)) !== undefined);
    const pid = handle.pid as number;
    const atExit = w.kills().filter(killed => killed === pid).length;
    // At most the one sweep of the group, made as it was reaped.
    expect(atExit).toBeLessThanOrEqual(1);
    await w.runner.signal(handle.handle, 'terminate');
    await w.runner.shutdown();
    await w.runner.stop(handle.handle, 'now');
    expect(w.kills().filter(killed => killed === pid)).toHaveLength(atExit);
  });
});
