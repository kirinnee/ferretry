import { afterEach, describe, expect, test } from 'bun:test';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { ok } from '@ferretry/std';
import { FERRET, until, type Script, type World, world } from '../support/world.ts';

/** `AcpApi.draft`: the reply the agent is writing now, read from the runner's memory while the turn runs (reply streaming). */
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

const update = (body: Record<string, unknown>) => ({ update: body });
const chunk = (text: string, kind = 'agent_message_chunk') =>
  update({ sessionUpdate: kind, content: { type: 'text', text } });

async function started(w: World, script: Script, launch = {}) {
  const result = await w.runner.start(await w.spec(script, launch));
  if (!result.ok) throw new Error(`start refused: ${result.error}\n${w.logLines()}`);
  handles.push([w, result.value.handle]);
  return result.value.handle;
}

describe('the reply being written', () => {
  test('grows while a message streams under one id, and is gone when the turn ends', async () => {
    const w = await open();
    const handle = await started(w, { prompts: [[chunk('Hel'), chunk('lo'), { hang: true }]] });
    expect(w.runner.draft(FERRET)).toBeUndefined();
    await w.runner.deliver(handle, { text: 'hi' });
    await until(() => w.runner.draft(FERRET)?.text === 'Hello');
    const first = w.runner.draft(FERRET);
    expect(first?.id).toMatch(new RegExp(`^acp:${FERRET}:\\d+:\\d+:\\d+$`, 'u'));
    await w.runner.stopTurn?.(handle, { key: 'Escape', whenIdle: false });
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    expect(w.runner.draft(FERRET)).toBeUndefined();
  });

  test('keeps its id as chunks arrive and takes a new one for the next block', async () => {
    const w = await open();
    const handle = await started(w, {
      prompts: [
        [
          chunk('one '),
          { wait: 40 },
          chunk('more'),
          { wait: 40 },
          update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read', kind: 'read' }),
          { wait: 40 },
          chunk('second reply'),
          { hang: true },
        ],
      ],
    });
    const seen: { id: string; text: string }[] = [];
    const watch = setInterval(() => {
      const now = w.runner.draft(FERRET);
      if (now !== undefined && JSON.stringify(seen.at(-1)) !== JSON.stringify(now)) seen.push(now);
    }, 2);
    await w.runner.deliver(handle, { text: 'go' });
    await until(() => w.runner.draft(FERRET)?.text === 'second reply');
    clearInterval(watch);
    // The last sample may not have been taken yet when the wait ended.
    const last = w.runner.draft(FERRET);
    if (last !== undefined && JSON.stringify(seen.at(-1)) !== JSON.stringify(last)) seen.push(last);
    const ids = [...new Set(seen.map(draft => draft.id))];
    expect(ids).toHaveLength(2);
    expect(seen.filter(draft => draft.id === ids[0]).at(-1)?.text).toBe('one more');
    expect(seen.filter(draft => draft.id === ids[0]).every(draft => 'one more'.startsWith(draft.text))).toBe(true);
    expect(seen.at(-1)).toEqual({ id: ids[1] as string, text: 'second reply' });
  });

  test('is not offered for a thought, nor for a ferret with no live agent', async () => {
    const w = await open();
    const handle = await started(w, {
      prompts: [[chunk('pondering', 'agent_thought_chunk'), { hang: true }]],
    });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.records()).some(record => record.kind === 'user'));
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(w.runner.draft(FERRET)).toBeUndefined();
    expect(w.runner.draft(ferretId('f-nobody'))).toBeUndefined();
    await w.runner.stopTurn?.(handle, { key: 'Escape', whenIdle: false });
  });

  test('never shows a value handed to the agent, even one split across two chunks', async () => {
    const CANARY = 'canary-7f3a91-do-not-leak';
    const server = { name: 'tools', command: '/usr/bin/tools', args: [], env: { TOKEN: CANARY } };
    const w = await open(async servers => ok(servers));
    const handle = await started(
      w,
      { prompts: [[chunk('the token is canary-7f3a'), chunk('91-do-not-leak, said twice'), { hang: true }]] },
      { mcpServers: [server] },
    );
    await w.runner.deliver(handle, { text: 'go' });
    await until(() => (w.runner.draft(FERRET)?.text ?? '').endsWith('said twice'));
    const shown = w.runner.draft(FERRET)?.text ?? '';
    expect(shown).toBe('the token is [redacted], said twice');
    expect(shown).not.toContain('canary-7f3a');
    await w.runner.stopTurn?.(handle, { key: 'Escape', whenIdle: false });
  });
  test('holds back the start of a runner-only value until it is whole, then masks it', async () => {
    const CANARY = 'canary-7f3a91-do-not-leak';
    const server = { name: 'tools', command: '/usr/bin/tools', args: [], env: { TOKEN: CANARY } };
    const w = await open(async servers => ok(servers));
    const handle = await started(
      w,
      { prompts: [[chunk('the token is canary-7f3a91-do-not-le'), { wait: 400 }, chunk('ak, done'), { hang: true }]] },
      { mcpServers: [server] },
    );
    await w.runner.deliver(handle, { text: 'go' });
    await until(() => w.runner.draft(FERRET) !== undefined);
    const seen: string[] = [];
    const watch = setInterval(() => seen.push(w.runner.draft(FERRET)?.text ?? ''), 2);
    await until(() => (w.runner.draft(FERRET)?.text ?? '').endsWith('done'));
    clearInterval(watch);
    expect(seen).toContain('the token is ');
    expect(seen.some(text => text.includes('canary'))).toBe(false);
    expect(w.runner.draft(FERRET)?.text).toBe('the token is [redacted], done');
    await w.runner.stopTurn?.(handle, { key: 'Escape', whenIdle: false });
  });

  test('a new life never reuses the previous life’s id for its first block', async () => {
    const ids: string[] = [];
    const w = await open();
    for (const life of [1, 2]) {
      const handle = await started(w, { prompts: [[chunk(`reply ${life}`), { hang: true }]] });
      await w.runner.deliver(handle, { text: 'go' });
      await until(() => w.runner.draft(FERRET)?.text === `reply ${life}`);
      ids.push(w.runner.draft(FERRET)?.id ?? '');
      await w.runner.stopTurn?.(handle, { key: 'Escape', whenIdle: false });
      await w.runner.stop(handle, 'now');
    }
    // Both lives began their first block at the same generation: only the life tells them apart.
    expect(ids[0]?.split(':').at(-1)).toBe(ids[1]?.split(':').at(-1));
    expect(ids[0]).not.toBe(ids[1]);
  });
});
