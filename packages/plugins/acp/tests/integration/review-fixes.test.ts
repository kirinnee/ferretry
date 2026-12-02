import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { PermissionRequestSchema } from '@ferretry/plugin-claude-code/contract';
import { ok } from '@ferretry/std';
import { RESTART_CUT_OFF } from '../../contract/index.ts';
import { FERRET, until, type Script, type World, world } from '../support/world.ts';

/** The review's five findings, each as the failure it found: red on the first revision, green after the fix. */
const worlds: World[] = [];
const handles: [World, RunnerHandle][] = [];
const open = async (mcp?: Parameters<typeof world>[0]): Promise<World> => {
  const made = await world(mcp);
  worlds.push(made);
  return made;
};
afterEach(async () => {
  for (const [made, handle] of handles.splice(0)) await made.runner.stop(handle, 'now').catch(() => undefined);
  for (const made of worlds.splice(0)) await made.done();
});

async function started(w: World, script: Script = {}, launch = {}, ferret = FERRET) {
  const result = await w.runner.start(await w.spec(script, launch, undefined, ferret));
  if (!result.ok) throw new Error(`start refused: ${result.error}\n${w.logLines()}`);
  handles.push([w, result.value.handle]);
  return result.value;
}

const ONCE = [
  { optionId: 'yo', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'no', name: 'Reject once', kind: 'reject_once' },
];
// The SAME metadata every time: tool call id, title, kind, input and options.
const ask = {
  permission: {
    toolCall: { toolCallId: 'tc-1', title: 'Run ls', kind: 'execute', rawInput: { c: 'ls' } },
    options: ONCE,
  },
};
const cardOf = async (w: World, handle: RunnerHandle) =>
  PermissionRequestSchema.parse((await w.runner.look(handle))?.request);
const answers = async (w: World): Promise<string[]> =>
  (await Bun.file(w.logPath).text())
    .split('\n')
    .filter(line => line.includes('permissionAnswer'))
    .map(line => line);

describe('finding 1: an approval answers one request on one ferret, once', () => {
  test('two requests with identical content get different ids, and the first id answers nothing once the second is held', async () => {
    const w = await open();
    const { handle } = await started(w, { prompts: [[ask, ask, { end: 'end_turn' }]] });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    const first = await cardOf(w, handle);
    expect(await w.runner.answerRequest?.(handle, first.id, { kind: 'choice', number: 1 })).toBe('answered');
    await until(async () => (await answers(w)).length === 1);
    await until(async () => (await w.runner.look(handle))?.permission === true);
    const second = await cardOf(w, handle);
    expect(second.id).not.toBe(first.id);
    // The delayed answer to the FIRST request is a replay: it must not approve the second.
    expect(await w.runner.answerRequest?.(handle, first.id, { kind: 'choice', number: 1 })).toBe('gone');
    expect((await answers(w)).length).toBe(1);
    expect(await w.runner.answerRequest?.(handle, second.id, { kind: 'deny' })).toBe('answered');
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
  });

  test("the same request on two ferrets has two ids, and one ferret's id answers nothing on the other", async () => {
    const w = await open();
    const other = ferretId('f-acp-other');
    const one = await started(w, { prompts: [[ask, { end: 'end_turn' }]] }, {}, FERRET);
    const two = await started(w, { prompts: [[ask, { end: 'end_turn' }]] }, {}, other);
    await w.runner.deliver(one.handle, { text: 'go' });
    await w.runner.deliver(two.handle, { text: 'go' });
    await until(async () => (await w.runner.look(one.handle))?.permission === true);
    await until(async () => (await w.runner.look(two.handle))?.permission === true);
    const onCard = await cardOf(w, one.handle);
    const otherCard = await cardOf(w, two.handle);
    expect(onCard.id).not.toBe(otherCard.id);
    expect(await w.runner.answerRequest?.(two.handle, onCard.id, { kind: 'choice', number: 1 }, other)).toBe('gone');
    expect(await w.runner.answerRequest?.(one.handle, otherCard.id, { kind: 'choice', number: 1 }, FERRET)).toBe(
      'gone',
    );
    expect((await answers(w)).length).toBe(0);
    expect(await w.runner.answerRequest?.(one.handle, onCard.id, { kind: 'deny' }, FERRET)).toBe('answered');
    // Said once: answering again is a replay.
    expect(await w.runner.answerRequest?.(one.handle, onCard.id, { kind: 'deny' }, FERRET)).toBe('gone');
  });

  test('an offer that repeats an option id is refused to the agent, and nothing is held', async () => {
    const w = await open();
    const duplicate = { permission: { ...ask.permission, options: [ONCE[0], { ...ONCE[1], optionId: 'yo' }] } };
    const { handle } = await started(w, { prompts: [[duplicate, { end: 'end_turn' }]] });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    expect((await w.runner.look(handle))?.permission).toBe(false);
  });
});

describe('finding 2: only an exact known launch shape reaches spawn', () => {
  const NODE = [process.execPath, '/agent/entry.js'];
  test.each([
    [
      'an inspector flag the old block list never named',
      ['env', ...NODE, '--profile', 'acp', '--inspect=0.0.0.0:9229'],
    ],
    ['an address flag spelled another way', ['env', ...NODE, '--profile', 'acp', '--address', '0.0.0.0']],
    ['a different mode with no listener word in it', ['env', ...NODE, '--profile', 'repl']],
    ['an env option that runs a program', ['env', '-S', 'sh -c true', ...NODE, '--profile', 'acp']],
    ['an assignment', ['env', 'ADDR=0.0.0.0', ...NODE, '--profile', 'acp']],
    ['a relative program', ['env', 'node', 'entry.js', '--profile', 'acp']],
  ])('%s starts nothing, on a start or a resume', async (_name, command) => {
    const w = await open();
    const spec = await w.spec();
    expect(await w.runner.start({ ...spec, command })).toEqual({ ok: false, error: 'failed' });
    expect(await w.runner.resume({ ...spec, command }, 'sess')).toEqual({ ok: false, error: 'failed' });
    expect(w.started()).toEqual([]);
    expect(w.logLines()).toMatch(/not a known ACP launch shape|sets a variable no harness registered/u);
  });
});

describe('finding 3 (R5): a value the agent echoes is stored nowhere', () => {
  const CANARY = 'canary-7f3a91-do-not-leak';
  const server = { name: 'tools', command: '/usr/bin/tools', args: [], env: { TOKEN: CANARY } };
  const update = (body: Record<string, unknown>) => ({ update: body });
  const chunk = (message: string) =>
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: message } });

  test('a tool input, a tool output, a title, a message split across chunks and a held request are all masked', async () => {
    const w = await open(async servers => ok(servers));
    const { handle } = await started(
      w,
      {
        prompts: [
          [
            chunk(`the token is canary-7f3a`),
            chunk('91-do-not-leak, said twice'),
            update({
              sessionUpdate: 'tool_call',
              toolCallId: 't1',
              title: `curl -H ${CANARY}`,
              kind: 'execute',
              rawInput: { header: CANARY, quoted: [CANARY] },
            }),
            update({
              sessionUpdate: 'tool_call_update',
              toolCallId: 't1',
              status: 'completed',
              rawOutput: `echo ${CANARY}`,
            }),
            {
              permission: {
                toolCall: { toolCallId: 't2', title: `Run ${CANARY}`, kind: 'execute', rawInput: { c: CANARY } },
                options: ONCE,
              },
            },
          ],
        ],
      },
      { mcpServers: [server] },
    );
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    const shown = JSON.stringify([await w.runner.look(handle), await w.runner.observe?.(handle)]);
    expect(shown).not.toContain(CANARY);
    await w.runner.answerRequest?.(handle, (await cardOf(w, handle)).id, { kind: 'deny' });
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    const stored = JSON.stringify(await w.records());
    expect(stored).not.toContain(CANARY);
    expect(stored).not.toContain('canary-7f3a');
    expect(stored).toContain('[redacted]');
    expect(w.logLines()).not.toContain(CANARY);
  });

  test('a crash with buffered output flushes it masked', async () => {
    const w = await open(async servers => ok(servers));
    const { handle } = await started(
      w,
      { prompts: [[chunk(`partial ${CANARY}`), { crash: 1 }]] },
      { mcpServers: [server] },
    );
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => !(await w.runner.alive(handle)));
    await until(async () => (await w.records()).some(record => record.kind === 'turn' && record.state === 'aborted'));
    const stored = JSON.stringify(await w.records());
    expect(stored).toContain('partial [redacted]');
    expect(stored).not.toContain(CANARY);
    expect(w.logLines()).not.toContain(CANARY);
  });
});

describe('finding 4 (R1): a cut-off turn is said, however long it ran', () => {
  test('a turn with far more records than the old 200-record window is still found after a restart, and said once', async () => {
    const w = await open();
    const many = Array.from({ length: 450 }, (_, index) => ({
      update: { sessionUpdate: 'tool_call_update', toolCallId: `t${index}`, status: 'completed', rawOutput: 'x' },
    }));
    const { handle } = await started(w, { prompts: [[...many, { hang: true }]] });
    await w.runner.deliver(handle, { text: 'long job' });
    await until(
      async () => (await w.transcripts.records((await w.transcripts.latest(FERRET)) as string, 1_000)).length > 400,
    );
    const after = w.restarted();
    expect(await after.gone(FERRET)).toBe(true);
    expect(await after.interruption(FERRET)).toBe(RESTART_CUT_OFF);
    const records = await w.records();
    expect(records.at(-2)).toMatchObject({ kind: 'turn', state: 'aborted', cause: 'daemon-restart' });
    expect(records.at(-1)).toMatchObject({ kind: 'error', message: RESTART_CUT_OFF });
    expect(await after.interruption(FERRET)).toBeUndefined();
  });

  test('a turn the agent finished leaves nothing pending, and a resume after an unsaid cut-off says it in the old transcript', async () => {
    const w = await open();
    const first = await started(w, { prompts: [[{ hang: true }]] });
    await w.runner.deliver(first.handle, { text: 'one' });
    await until(async () => (await w.records()).length === 2);
    const restarted = w.restarted();
    const resumed = await restarted.start(await w.spec({ session: 'sess-2' }));
    if (!resumed.ok) throw new Error('start refused');
    handles.push([{ ...w, runner: restarted } as World, resumed.value.handle]);
    // Nobody asked `interruption` (the stop path): the next start still says the old turn was cut off, in the old transcript.
    const old = (await w.transcripts.latest(FERRET)) as string;
    const found = await w.transcripts.records(old, 50);
    expect(found.some(record => record.kind === 'error' && record.message === RESTART_CUT_OFF)).toBe(true);
    expect(await restarted.interruption(FERRET)).toBeUndefined();
  });
});

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('finding 5: a child never outlives what owns it', () => {
  test('stdout closing while the child stays alive ends it: killed, the turn aborted, the agent gone', async () => {
    const w = await open();
    const { handle, pid } = await started(w, { prompts: [[{ closeStdout: true }]] });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => !(await w.runner.alive(handle)));
    await until(() => !alive(pid as number));
    await until(async () => (await w.records()).some(record => record.kind === 'turn' && record.state === 'aborted'));
    expect(w.logLines()).toContain('an ACP agent ended');
  });

  test('a descendant the agent leaves behind dies with the agent, not later', async () => {
    const w = await open();
    const orphanPid = w.pathIn('orphan.pid');
    const { handle } = await started(w, { orphanPid, prompts: [[{ orphan: true }, { crash: 0 }]] });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => !(await w.runner.alive(handle)));
    const orphan = Number(readFileSync(orphanPid, 'utf8'));
    await until(() => !alive(orphan), 5_000);
  });

  test('stopping the runner (the daemon stopping) ends every child, and the turn stays pending to be said after', async () => {
    const w = await open();
    const { handle, pid } = await started(w, { prompts: [[{ hang: true }]] });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.records()).length === 2);
    await w.runner.shutdown();
    expect(alive(pid as number)).toBe(false);
    // Not recorded as the agent's own end: the restart is what cut it.
    expect(await w.restarted().interruption(FERRET)).toBe(RESTART_CUT_OFF);
  });
});
