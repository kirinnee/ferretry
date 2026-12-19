import { afterEach, describe, expect, test } from 'bun:test';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import type { AcpExtensionMethod } from '../../contract/index.ts';
import { PermissionRequestSchema } from '@ferretry/plugin-claude-code/contract';
import { FERRET, until, type World, world } from '../support/world.ts';

const PERMISSION = {
  permission: {
    toolCall: { toolCallId: 'tc-1', title: 'Run ls', kind: 'execute', rawInput: { command: 'ls' } },
    options: [
      { optionId: 'yo', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'no', name: 'Reject once', kind: 'reject_once' },
    ],
  },
};

/**
 * `AcpApi.request`: one bounded, masked request to the live agent in a `_ferretry/*` method. Nothing of its params or its answer is
 * ever logged or written to the transcript, and a failure is said in fixed words, never the agent's.
 */
const CANARY = 'canary-4c19e0-do-not-leak';
const VAULT = 'vault-secret-91b7d2';
const worlds: World[] = [];
const handles: [World, RunnerHandle][] = [];
afterEach(async () => {
  for (const [made, handle] of handles.splice(0)) await made.runner.stop(handle, 'now').catch(() => undefined);
  for (const made of worlds.splice(0)) await made.done();
});

async function started(servers: readonly unknown[] = []): Promise<World> {
  const w = await world(undefined, [VAULT]);
  worlds.push(w);
  const result = await w.runner.start(await w.spec({}, { mcpServers: servers as never }));
  if (!result.ok) throw new Error(`start refused: ${result.error}\n${w.logLines()}`);
  handles.push([w, result.value.handle]);
  return w;
}
const ask = (w: World, method: string, params: unknown, deadline = 5_000) =>
  w.runner.request(FERRET, method as AcpExtensionMethod, params, deadline);

describe('an extension request to the live agent', () => {
  test('it answers what the agent answered', async () => {
    const w = await started();
    expect(await ask(w, '_ferretry/echo', { tool: 'plot', args: { n: 3 } })).toEqual({
      ok: true,
      value: { echo: { tool: 'plot', args: { n: 3 } } },
    });
  });

  test('the answer is masked: a value the Vault holds, and a value the runner handed the agent, never come back', async () => {
    const server = { name: 'tools', command: '/usr/bin/tools', args: [], env: { TOKEN: CANARY } };
    const w = await started([server]);
    const answered = await ask(w, '_ferretry/echo', { a: `x ${VAULT} y`, b: [CANARY], [CANARY]: 1 });
    expect(JSON.stringify(answered)).not.toContain(VAULT);
    expect(JSON.stringify(answered)).not.toContain(CANARY);
    expect(answered.ok).toBe(true);
  });

  test('nothing of the request or the answer is logged or written to the transcript', async () => {
    const w = await started();
    await ask(w, '_ferretry/echo', { secret: CANARY });
    await ask(w, '_ferretry/fail', { secret: CANARY });
    expect(w.logLines()).not.toContain(CANARY);
    expect(JSON.stringify(await w.records())).not.toContain(CANARY);
  });

  test("an agent's own error is said in fixed words: its message (and any value in it) is dropped", async () => {
    const w = await started();
    const answered = await ask(w, '_ferretry/fail', { secret: CANARY });
    expect(answered).toEqual({
      ok: false,
      error: { code: -32000, message: 'the agent answered with an error (-32000)' },
    });
  });

  test('an agent that never answers fails at the deadline, and the next request still works', async () => {
    const w = await started();
    expect(await ask(w, '_ferretry/hang', {}, 80)).toEqual({
      ok: false,
      error: { code: -32001, message: 'the agent did not answer in time' },
    });
    expect((await ask(w, '_ferretry/echo', 1)).ok).toBe(true);
  });

  test('an ask an extension request caused ends with it: cancelled, never allowed late, and it does not block the next ask', async () => {
    const w = await world();
    worlds.push(w);
    const result = await w.runner.start(
      await w.spec({ prompts: [[PERMISSION, { end: 'end_turn' }]] }, { permissions: 'ask' }),
    );
    if (!result.ok) throw new Error('start refused');
    const handle = result.value.handle;
    handles.push([w, handle]);
    const pending = ask(w, '_ferretry/ask', {}, 300);
    await until(async () => (await w.runner.look(handle))?.permission === true);
    const card = PermissionRequestSchema.parse((await w.runner.look(handle))?.request);
    expect(card.tool).toBe('app notes: save');
    // The request's deadline passes: the card goes, the agent is told cancelled.
    expect(await pending).toMatchObject({ ok: false, error: { code: -32001 } });
    expect((await w.runner.look(handle))?.permission).toBe(false);
    await until(async () => (await Bun.file(w.logPath).text()).includes('extensionAskAnswer'));
    expect(await Bun.file(w.logPath).text()).toContain('"extensionAskAnswer":{"outcome":{"outcome":"cancelled"}}');
    // A late Allow finds nothing to allow.
    expect(await w.runner.answerRequest?.(handle, card.id, { kind: 'choice', number: 1 })).toBe('gone');
    // The model's own ask now reaches the person (it is not refused as "invalid params").
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    expect(PermissionRequestSchema.parse((await w.runner.look(handle))?.request).tool).toBe('Run ls');
    expect(await Bun.file(w.logPath).text()).not.toContain('permissionAnswer');
  });

  test('an app ask that arrives after its request ended is cancelled at once, not held', async () => {
    const w = await started();
    expect((await ask(w, '_ferretry/ask-after', {})).ok).toBe(true);
    await until(async () => (await Bun.file(w.logPath).text()).includes('extensionAskAnswer'));
    expect(await Bun.file(w.logPath).text()).toContain('"extensionAskAnswer":{"outcome":{"outcome":"cancelled"}}');
    expect((await w.runner.look(handles[0]![1]))?.permission).toBe(false);
  });

  test('an answer over the bound is refused, not kept', async () => {
    const w = await started();
    expect(await ask(w, '_ferretry/big', {})).toEqual({
      ok: false,
      error: { code: -32603, message: 'the agent answered with more than may be kept' },
    });
  });

  test('a masker that is down drops the answer: nothing unchecked leaves', async () => {
    const w = await world(undefined, [], undefined, true);
    worlds.push(w);
    const result = await w.runner.start(await w.spec());
    if (!result.ok) throw new Error('start refused');
    handles.push([w, result.value.handle]);
    expect(await ask(w, '_ferretry/echo', { a: 1 })).toEqual({
      ok: false,
      error: { code: -32603, message: 'the answer could not be checked for secrets and was dropped' },
    });
  });

  test('a method outside _ferretry/ is refused and never sent: the namespace is closed', async () => {
    const w = await started();
    for (const method of ['session/prompt', 'initialize', '_ferretry/', 'session/cancel']) {
      expect(await ask(w, method, {})).toMatchObject({ ok: false, error: { code: -32601 } });
    }
    expect(await w.methods()).toEqual(['initialize', 'session/new']);
  });

  test('params over the bound are refused before they are sent', async () => {
    const w = await started();
    const answered = await ask(w, '_ferretry/echo', { blob: 'x'.repeat(1024 * 1024 + 1) });
    expect(answered).toMatchObject({ ok: false, error: { code: -32602 } });
    expect(await ask(w, '_ferretry/echo', 10n)).toMatchObject({ ok: false, error: { code: -32602 } });
  });

  test('a ferret with no live agent, or whose agent ended, is told so', async () => {
    const w = await world();
    worlds.push(w);
    expect(await ask(w, '_ferretry/echo', {})).toEqual({
      ok: false,
      error: { code: -32000, message: 'the ferret has no live agent' },
    });
  });

  test('an agent that ends while the request waits answers it as ended', async () => {
    const w = await started();
    const pending = ask(w, '_ferretry/hang', {}, 10_000);
    await Bun.sleep(50);
    await w.runner.stop(handles[0]?.[1] as RunnerHandle, 'now');
    expect(await pending).toEqual({
      ok: false,
      error: { code: -32002, message: 'the agent ended before it answered' },
    });
  });
});
