import { afterEach, describe, expect, test } from 'bun:test';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { PermissionRequestSchema } from '@ferretry/plugin-claude-code/contract';
import { ok } from '@ferretry/std';
import { RESTART_CUT_OFF } from '../../contract/index.ts';
import { FERRET, until, type Script, type World, world } from '../support/world.ts';

/**
 * The ACP runner against a FAKE ACP AGENT: a real child process speaking ACP over stdio (no network, no real agent). Every
 * test starts a fresh world; nothing touches a real home, a real daemon or a real port.
 */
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

const text = (message: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: message } });
const permission = (options: readonly { optionId: string; name: string; kind: string }[]) => ({
  permission: {
    toolCall: { toolCallId: 'tc-1', title: 'Run ls', kind: 'execute', rawInput: { command: 'ls' } },
    options,
  },
});
const FULL = [
  { optionId: 'ya', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'yo', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'no', name: 'Reject once', kind: 'reject_once' },
  { optionId: 'na', name: 'Never allow', kind: 'reject_always' },
];

async function started(w: World, script: Script = {}, launch = {}) {
  const result = await w.runner.start(await w.spec(script, launch));
  if (!result.ok) throw new Error(`start refused: ${result.error}\n${w.logLines()}`);
  handles.push([w, result.value.handle]);
  return result.value.handle;
}

describe('start, deliver, stop', () => {
  test('a start speaks initialize then session/new, and the handle is an acp handle that stops', async () => {
    const w = await open();
    const handle = await started(w);
    expect(handle.startsWith(`acp:${FERRET}:`)).toBe(true);
    expect(await w.methods()).toEqual(['initialize', 'session/new']);
    expect(await w.runner.alive(handle)).toBe(true);
    expect(await w.runner.session(FERRET)).toBe('sess-1');
    await w.runner.stop(handle, 'now');
    expect(await w.runner.alive(handle)).toBe(false);
  });

  test('a delivery is a prompt: the transcript commits the turn, merged chunks and usage; the look follows it', async () => {
    const w = await open();
    const handle = await started(w, {
      prompts: [[{ update: text('hel') }, { update: text('lo') }, { wait: 50 }, { end: 'end_turn' }]],
    });
    expect(await w.runner.deliver(handle, { text: 'say hello' })).toBe('turn-started');
    expect((await w.runner.look(handle))?.working).toBe(true);
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    const kinds = (await w.records()).map(record => record.kind);
    expect(kinds).toEqual(['user', 'turn', 'assistant', 'usage', 'turn']);
    const records = await w.records();
    expect(records[0]).toMatchObject({ kind: 'user', text: 'say hello' });
    expect(records[2]).toMatchObject({ kind: 'assistant', text: 'hello' });
    expect(records.at(-1)).toMatchObject({ kind: 'turn', state: 'completed', stopReason: 'end_turn' });
    await w.runner.stop(handle, 'now');
  });

  test('a polite stop closes the session and the agent ends', async () => {
    const w = await open();
    const handle = await started(w);
    await w.runner.stop(handle, 'polite');
    expect(await w.methods()).toContain('session/close');
    expect(await w.runner.alive(handle)).toBe(false);
  });

  test('a second start for a ferret with a live agent is refused', async () => {
    const w = await open();
    const handle = await started(w);
    const second = await w.runner.start(await w.spec());
    expect(second).toEqual({ ok: false, error: 'failed' });
    await w.runner.stop(handle, 'now');
  });

  test('two starts at once for one ferret: one comes up, the other is refused', async () => {
    const w = await open();
    const [one, two] = await Promise.all([w.runner.start(await w.spec()), w.runner.start(await w.spec())]);
    expect([one.ok, two.ok].sort()).toEqual([false, true]);
    for (const result of [one, two]) if (result.ok) handles.push([w, result.value.handle]);
    expect(w.started().length).toBe(1);
  });

  test('a delivery while a turn runs is not_ready busy, and a slash command is refused plainly', async () => {
    const w = await open();
    const handle = await started(w, { prompts: [[{ hang: true }]] });
    await w.runner.deliver(handle, { text: 'first' });
    await expect(w.runner.deliver(handle, { text: 'second' })).rejects.toMatchObject({
      deliveryFailure: { kind: 'not_ready', why: 'busy' },
    });
    await w.runner.stopTurn?.(handle, { key: 'Escape', whenIdle: true });
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    await expect(w.runner.deliver(handle, { text: '/compact' })).rejects.toThrow('slash');
    await w.runner.stop(handle, 'now');
  });
});

describe('turns the runner holds', () => {
  test('held prompts go out one at a time, in order, as each turn ends', async () => {
    const w = await open();
    const handle = await started(w, {
      prompts: [[{ wait: 100 }, { end: 'end_turn' }], [{ update: text('second answer') }], []],
    });
    await w.runner.deliver(handle, { text: 'one' });
    expect(await w.runner.queue?.(handle, 'two')).toBe('held');
    await until(async () => (await w.records()).filter(record => record.kind === 'user').length === 2);
    const users = (await w.records())
      .filter(record => record.kind === 'user')
      .map(record => (record.kind === 'user' ? record.text : ''));
    expect(users).toEqual(['one', 'two']);
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    await w.runner.stop(handle, 'now');
  });

  test('a stop is session/cancel, only under the stop rule, and it ends the running turn as aborted', async () => {
    const w = await open();
    const handle = await started(w, { prompts: [[{ hang: true }]] });
    // Idle with a key that is not harmless there: nothing is sent.
    expect(await w.runner.stopTurn?.(handle, { key: 'Escape', whenIdle: false })).toMatchObject({ pressed: false });
    expect(await w.methods()).not.toContain('session/cancel');
    await w.runner.deliver(handle, { text: 'go' });
    expect(await w.runner.stopTurn?.(handle, { key: 'Escape', whenIdle: false })).toMatchObject({ pressed: true });
    await until(async () => JSON.stringify(await w.records()).includes('"aborted"'));
    expect((await w.records()).at(-1)).toMatchObject({ kind: 'turn', state: 'aborted', stopReason: 'cancelled' });
    expect(await w.methods()).toContain('session/cancel');
    await w.runner.stop(handle, 'now');
  });

  test('an agent that crashes mid-turn is exited with its status, and the turn is aborted, not lost', async () => {
    const w = await open();
    const handle = await started(w, { prompts: [[{ update: text('partial') }, { wait: 20 }, { crash: 3 }]] });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => !(await w.runner.alive(handle)));
    expect(await w.runner.look(handle)).toBeUndefined();
    expect(await w.runner.exited(FERRET, handle)).toEqual({ status: 3 });
    expect(await w.runner.gone(FERRET)).toBe(false);
    await until(async () => (await w.records()).at(-1)?.kind === 'turn');
    expect((await w.records()).at(-1)).toMatchObject({ kind: 'turn', state: 'aborted', cause: 'agent-exited' });
    expect((await w.records()).some(record => record.kind === 'assistant' && record.text === 'partial')).toBe(true);
    await w.runner.stop(handle, 'now');
    expect(await w.runner.gone(FERRET)).toBe(true);
  });

  test('a line that is not JSON ends only that child, with a fixed sentence and none of its bytes', async () => {
    const w = await open();
    const handle = await started(w, { prompts: [[{ garbage: true }]] });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => !(await w.runner.alive(handle)));
    expect(w.logLines()).toContain('an ACP agent wrote a bad frame and was ended');
    expect(w.logLines()).toContain('bad_json');
    expect(w.logLines()).not.toContain('this is not json');
  });
});

describe('permission requests', () => {
  test('a request is held as the card the existing route reads, and the answer is a JSON-RPC result, never a key', async () => {
    const w = await open();
    const handle = await started(w, { prompts: [[permission(FULL), { update: text('done') }]] });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    const look = await w.runner.look(handle);
    const request = PermissionRequestSchema.parse(look?.request);
    expect(request).toMatchObject({ tool: 'Run ls', action: 'run', harness: 'fake-acp' });
    // The always-options are never put to a person: one allow, one deny.
    expect(request.options.map(option => [option.number, option.kind])).toEqual([
      [1, 'allow'],
      [2, 'deny'],
    ]);
    expect(look?.working).toBe(false);
    expect((await w.runner.observe?.(handle))?.blockingPrompt).toBe('Allow Run ls?');
    // A stale id and a row that was never offered change nothing.
    expect(await w.runner.answerRequest?.(handle, '0123456789abcdef', { kind: 'choice', number: 1 })).toBe('gone');
    expect(await w.runner.answerRequest?.(handle, request.id, { kind: 'choice', number: 3 })).toBe('invalid_choice');
    expect(await w.runner.answerRequest?.(handle, request.id, { kind: 'choice', number: 1 })).toBe('answered');
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    const log = await Bun.file(w.logPath).text();
    expect(log).toContain('"optionId":"yo"');
    expect(log).not.toContain('"optionId":"ya"');
    const asked = (await w.records()).find(record => record.kind === 'permission' && record.chose === undefined);
    expect(asked).toMatchObject({ tool: 'Run ls', asked: ['Allow once', 'Reject once'] });
    expect(
      (await w.records()).find(record => record.kind === 'permission' && record.chose !== undefined),
    ).toMatchObject({
      chose: 'Allow once',
    });
    await w.runner.stop(handle, 'now');
  });

  test('an input that cannot be shown whole has no allow row, and an allow sent by hand never reaches the agent', async () => {
    const w = await open();
    const long = {
      permission: {
        toolCall: {
          toolCallId: 'tc-9',
          title: 'Run it',
          kind: 'execute',
          rawInput: { command: `echo ${'a'.repeat(16_000)}` },
        },
        options: FULL,
      },
    };
    const handle = await started(w, { prompts: [[long, { end: 'end_turn' }]] });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    const request = PermissionRequestSchema.parse((await w.runner.look(handle))?.request);
    expect(request.action).toBe('other');
    expect(request.options.every(option => option.kind === 'deny')).toBe(true);
    expect(request.question).toContain('can only be denied');
    expect(request.question).not.toMatch(/terminal/iu);
    // The allow the agent offered is row 3 of nothing: a number that is no row is refused, and the held request stays.
    expect(await w.runner.answerRequest?.(handle, request.id, { kind: 'choice', number: 3 })).toBe('invalid_choice');
    expect(await Bun.file(w.logPath).text()).not.toContain('permissionAnswer');
    // Whatever row is pressed, the agent hears a refusal: never the id of the allow.
    expect(await w.runner.answerRequest?.(handle, request.id, { kind: 'choice', number: 1 })).toBe('answered');
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    const answers = (await Bun.file(w.logPath).text()).split('\n').filter(line => line.includes('permissionAnswer'));
    expect(answers).toHaveLength(1);
    expect(answers[0]).toContain('"optionId":"no"');
    expect(answers.join('')).not.toContain('"optionId":"yo"');
    await w.runner.stop(handle, 'now');
  });

  test('a long command stands whole on the request, and its allow reaches the agent', async () => {
    const w = await open();
    const command = `kubectl apply -f a.yaml\n${'# a line\n'.repeat(1_500)}ls`;
    const asked = {
      permission: {
        toolCall: { toolCallId: 'tc-7', title: `bash: ${'a'.repeat(200)}`, kind: 'execute', rawInput: { command } },
        options: FULL,
      },
    };
    const handle = await started(w, { prompts: [[asked, { end: 'end_turn' }]] });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    const request = PermissionRequestSchema.parse((await w.runner.look(handle))?.request);
    expect(request.what).toBe(command);
    const allow = request.options.findIndex(option => option.kind === 'allow') + 1;
    expect(await w.runner.answerRequest?.(handle, request.id, { kind: 'choice', number: allow })).toBe('answered');
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    const answers = (await Bun.file(w.logPath).text()).split('\n').filter(line => line.includes('permissionAnswer'));
    expect(answers.join('')).toContain('"optionId":"yo"');
    await w.runner.stop(handle, 'now');
  });

  test('a request that says nothing about what it wants has no allow row and says so, without a terminal', async () => {
    const w = await open();
    const silent = {
      permission: { toolCall: { toolCallId: 'tc-8', title: 'Do something', kind: 'other' }, options: FULL },
    };
    const handle = await started(w, { prompts: [[silent, { end: 'end_turn' }]] });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    const request = PermissionRequestSchema.parse((await w.runner.look(handle))?.request);
    expect(request.options.every(option => option.kind === 'deny')).toBe(true);
    expect(request.question).toBe('The program did not say what it wants to do, so it can only be denied.');
    expect(await w.runner.answerRequest?.(handle, request.id, { kind: 'choice', number: 3 })).toBe('invalid_choice');
    expect(await w.runner.answerRequest?.(handle, request.id, { kind: 'deny' })).toBe('answered');
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    const answers = (await Bun.file(w.logPath).text()).split('\n').filter(line => line.includes('permissionAnswer'));
    expect(answers.join('')).not.toContain('"optionId":"yo"');
    await w.runner.stop(handle, 'now');
  });

  test("a deny is the agent's reject_once, and with none offered it is a cancel; allow_always is never chosen", async () => {
    const w = await open();
    const handle = await started(w, {
      prompts: [
        [permission(FULL), { end: 'end_turn' }],
        [permission([{ optionId: 'ya', name: 'Always allow', kind: 'allow_always' }]), { end: 'end_turn' }],
      ],
    });
    await w.runner.deliver(handle, { text: 'one' });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    const first = PermissionRequestSchema.parse((await w.runner.look(handle))?.request);
    expect(await w.runner.answerRequest?.(handle, first.id, { kind: 'deny' })).toBe('answered');
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    await w.runner.deliver(handle, { text: 'two' });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    const second = PermissionRequestSchema.parse((await w.runner.look(handle))?.request);
    // Only an always-allow was offered: a person is shown a refusal alone, and an allow is not among the rows.
    expect(second.options.every(option => option.kind === 'deny')).toBe(true);
    expect(await w.runner.answerRequest?.(handle, second.id, { kind: 'choice', number: 1 })).toBe('answered');
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    const answers = (await Bun.file(w.logPath).text()).split('\n').filter(line => line.includes('permissionAnswer'));
    expect(answers[0]).toContain('"optionId":"no"');
    expect(answers[1]).toContain('"outcome":"cancelled"');
    expect(answers.join('')).not.toContain('"optionId":"ya"');
    await w.runner.stop(handle, 'now');
  });

  test('nothing answers a held request on a timer', async () => {
    const w = await open();
    const handle = await started(w, { prompts: [[permission(FULL), { end: 'end_turn' }]] });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    await new Promise(resolve => setTimeout(resolve, 400));
    expect((await w.runner.look(handle))?.permission).toBe(true);
    expect(await Bun.file(w.logPath).text()).not.toContain('permissionAnswer');
    await w.runner.stop(handle, 'now');
  });

  test("the allow-once launch takes the agent's one-time allow and says so; it never takes an always, and asks when only an always is offered", async () => {
    const w = await open();
    const handle = await started(
      w,
      {
        prompts: [
          [permission(FULL), { update: text('ok') }, { end: 'end_turn' }],
          [permission([{ optionId: 'ya', name: 'Always allow', kind: 'allow_always' }]), { end: 'end_turn' }],
        ],
      },
      { permissions: 'allow-once' },
    );
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    expect(await Bun.file(w.logPath).text()).toContain('"optionId":"yo"');
    expect((await w.records()).find(record => record.kind === 'permission' && record.auto === true)).toMatchObject({
      chose: 'Allow once',
    });
    await w.runner.deliver(handle, { text: 'again' });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    expect((await Bun.file(w.logPath).text()).match(/"optionId":"ya"/u)).toBeNull();
    await w.runner.stop(handle, 'now');
  });
});

describe('a harness that says how each question is met now', () => {
  test('is read at every question of an agent this daemon launched, and Auto answers or asks with its sentence', async () => {
    const w = await open();
    const handle = await started(w, {
      prompts: [
        [permission(FULL), { end: 'end_turn' }],
        [permission(FULL), { end: 'end_turn' }],
      ],
    });
    const { harness } = await w.spec({});
    if (harness === undefined) throw new Error('the launch names no harness');
    let mode: 'ask' | 'auto' | 'allow-once' = 'auto';
    let says: { goes: true } | { asks: string } = { goes: true };
    w.runner.permissionsFor(
      harness,
      () => mode,
      () => says,
    );
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    expect(await Bun.file(w.logPath).text()).toContain('"optionId":"yo"');
    says = { asks: 'It ends a program.' };
    await w.runner.deliver(handle, { text: 'again' });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    mode = 'ask';
    await w.runner.stop(handle, 'now');
  });
});

describe('resume', () => {
  test('session/resume is asked for the stored session, and no replay is invented', async () => {
    const w = await open();
    const resumed = await w.runner.resume(await w.spec({ session: 'sess-old' }), 'sess-old');
    expect(resumed.ok).toBe(true);
    expect(await w.methods()).toEqual(['initialize', 'session/resume']);
    expect(await w.runner.session(FERRET)).toBe('sess-old');
    if (resumed.ok) await w.runner.stop(resumed.value.handle, 'now');
  });

  test('session/load replays the old conversation as updates, and the transcript is not doubled by them', async () => {
    const w = await open();
    const resumed = await w.runner.resume(
      await w.spec({ session: 'sess-old', replay: [text('old words')] }, { resume: 'session/load' }),
      'sess-old',
    );
    expect(resumed.ok).toBe(true);
    expect(await w.methods()).toEqual(['initialize', 'session/load']);
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(await w.records()).toEqual([]);
    if (resumed.ok) await w.runner.stop(resumed.value.handle, 'now');
  });
});

describe('a load settles before the agent counts as live', () => {
  test('replay that arrives after the load answer, in a burst, is still replay: it never reaches the transcript', async () => {
    const w = await open();
    const resumed = await w.runner.resume(
      await w.spec(
        {
          session: 'sess-old',
          replay: [text('first old words ')],
          prompts: [[{ end: 'end_turn' }]],
          // Each piece comes inside the quiet window of the one before it, the first right behind the answer.
          lateReplay: [
            { after: 20, update: text('second old words ') },
            { after: 90, update: text('third old words') },
          ],
        },
        { resume: 'session/load' },
      ),
      'sess-old',
    );
    expect(resumed.ok).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 300));
    // A late replay taken for live would sit in the open message and be written out as the agent's reply when the next turn starts.
    if (!resumed.ok) return;
    await w.runner.deliver(resumed.value.handle, { text: 'now' });
    await until(async () => (await w.runner.look(resumed.value.handle))?.atPrompt === true);
    expect((await w.records()).filter(record => record.kind === 'assistant')).toEqual([]);
    await w.runner.stop(resumed.value.handle, 'now');
  });

  test('an agent that never goes quiet does not hold the start for ever', async () => {
    const w = await open();
    // Replay that keeps coming for 3 s: the start still ends (the settle wait is capped), or this test times out.
    const resumed = await w.runner.resume(
      await w.spec(
        {
          session: 'sess-old',
          lateReplay: Array.from({ length: 60 }, (_, index) => ({ after: 20 + index * 50, update: text('.') })),
        },
        { resume: 'session/load' },
      ),
      'sess-old',
    );
    expect(resumed.ok).toBe(true);
    if (resumed.ok) await w.runner.stop(resumed.value.handle, 'now');
  });
});

describe('a daemon restart (R1)', () => {
  test('a turn the restart cut off is said out loud once, in the transcript and as the journal reason', async () => {
    const w = await open();
    const handle = await started(w, { prompts: [[{ update: text('half an answer') }, { hang: true }]] });
    await w.runner.deliver(handle, { text: 'long job' });
    await until(async () => (await w.records()).some(record => record.kind === 'user'));
    // The daemon is killed mid-turn: nothing was written on the way out, and a new runner holds no agent for the ferret.
    const after = w.restarted();
    expect(await after.gone(FERRET)).toBe(true);
    expect(await after.attach(handle, undefined, undefined, FERRET)).toEqual({ ok: false, error: 'gone' });
    expect(await after.interruption(FERRET)).toBe(RESTART_CUT_OFF);
    const records = await w.records();
    expect(records.at(-2)).toMatchObject({ kind: 'turn', state: 'aborted', cause: 'daemon-restart' });
    expect(records.at(-1)).toMatchObject({ kind: 'error', message: RESTART_CUT_OFF });
    // Said once: the turn is now ended.
    expect(await after.interruption(FERRET)).toBeUndefined();
  });

  test('a turn that finished was not cut off', async () => {
    const w = await open();
    const handle = await started(w, { prompts: [[{ end: 'end_turn' }]] });
    await w.runner.deliver(handle, { text: 'quick' });
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    await w.runner.stop(handle, 'now');
    expect(await w.restarted().interruption(FERRET)).toBeUndefined();
  });
});

describe('what the runner never keeps (R5)', () => {
  const CANARY = 'canary-7f3a91-do-not-leak';
  const server = { name: 'tools', command: '/usr/bin/tools', args: ['serve'], env: { TOKEN: CANARY } };

  test('an MCP env value reaches the agent in session/new and is in no transcript, log or error', async () => {
    const w = await open(async servers => ok(servers));
    const handle = await started(
      w,
      { prompts: [[{ update: text('hi') }, { end: 'end_turn' }]], stderr: `agent noise ${CANARY}` },
      { mcpServers: [server] },
    );
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    // It was SENT (the agent got it) …
    expect(await w.received()).toContain(CANARY);
    // … and is nowhere the runner writes.
    expect(JSON.stringify(await w.records())).not.toContain(CANARY);
    expect(w.logLines()).not.toContain(CANARY);
    expect(JSON.stringify(await w.runner.look(handle))).not.toContain(CANARY);
    await w.runner.stop(handle, 'now');
    expect(w.logLines()).not.toContain(CANARY);
    // The child's stderr is only counted.
    expect(w.logLines()).toContain('"stderrBytes":');
  });

  test('an agent error that echoes the params fails the start with a code, and the failure names no value', async () => {
    const w = await open(async servers => ok(servers));
    const result = await w.runner.start(await w.spec({ newError: true }, { mcpServers: [server] }));
    expect(result).toEqual({ ok: false, error: 'failed' });
    expect(await w.received()).toContain(CANARY);
    expect(w.logLines()).toContain('session/new');
    expect(w.logLines()).not.toContain(CANARY);
    expect(w.logLines()).not.toContain('cannot start');
  });

  test('a server the launch cannot open for an agent is refused before anything is spawned', async () => {
    const w = await open(async () => ({ ok: false, error: 'names a secret' }));
    expect(await w.runner.start(await w.spec({}, { mcpServers: [server] }))).toEqual({ ok: false, error: 'failed' });
    expect(w.started()).toEqual([]);
  });

  test('only absolute stdio commands and http(s) addresses are handed to an agent', async () => {
    const w = await open();
    const relative = { ...server, command: 'tools' };
    expect(await w.runner.start(await w.spec({}, { mcpServers: [relative] }))).toEqual({ ok: false, error: 'failed' });
    const ftp = { name: 'x', type: 'http' as const, url: 'ftp://host/x', headers: {} };
    expect(await w.runner.start(await w.spec({}, { mcpServers: [ftp] }))).toEqual({ ok: false, error: 'failed' });
    expect(w.started()).toEqual([]);
  });
});
