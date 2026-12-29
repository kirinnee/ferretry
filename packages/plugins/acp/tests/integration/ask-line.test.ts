import { afterEach, describe, expect, test } from 'bun:test';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { PermissionRequestSchema } from '@ferretry/plugin-claude-code/contract';
import { until, type Script, type World, world } from '../support/world.ts';

/**
 * The line of questions through the real runner and a fake agent that asks several at once: they line up, one card at a time, each its
 * own card id; a yes can never fall on the next; Stop answers all cancelled; the 17th is refused; and an agent that goes on with a
 * question nobody answered is seen.
 */
const worlds: World[] = [];
const handles: [World, RunnerHandle][] = [];
afterEach(async () => {
  for (const [made, handle] of handles.splice(0)) await made.runner.stop(handle, 'now').catch(() => undefined);
  for (const made of worlds.splice(0)) await made.done();
});

const FULL = [
  { optionId: 'yo', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'no', name: 'Reject once', kind: 'reject_once' },
];
const asking = (tool: string) => ({
  toolCall: { toolCallId: tool, title: `Run ${tool}`, kind: 'execute', rawInput: { command: tool } },
  options: FULL,
});
const text = (message: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: message } });

async function begin(script: Script, launch = {}): Promise<{ w: World; handle: RunnerHandle }> {
  const w = await world();
  worlds.push(w);
  const result = await w.runner.start(await w.spec(script, launch));
  if (!result.ok) throw new Error(`start refused: ${result.error}\n${w.logLines()}`);
  handles.push([w, result.value.handle]);
  await w.runner.deliver(result.value.handle, { text: 'go' });
  return { w, handle: result.value.handle };
}

const cardOf = async (w: World, handle: RunnerHandle): Promise<{ id: string; tool: string }> => {
  const look = await w.runner.look(handle);
  const request = PermissionRequestSchema.parse(look?.request);
  return { id: request.id, tool: request.tool };
};
const answers = async (w: World): Promise<string[]> =>
  (await Bun.file(w.logPath).text()).split('\n').filter(line => line.includes('permissionAnswer'));

describe('questions line up', () => {
  test('two questions are two cards, one at a time, in order; each answer goes to its own question', async () => {
    const { w, handle } = await begin({
      prompts: [[{ permissions: [asking('first'), asking('second')] }, { update: text('done') }]],
    });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    const first = await cardOf(w, handle);
    expect(first.tool).toBe('Run first');
    // The answer to a card that is not on show falls on nothing; the one on show is answered once.
    expect(await w.runner.answerRequest?.(handle, '0123456789abcdef', { kind: 'choice', number: 1 })).toBe('gone');
    expect(await w.runner.answerRequest?.(handle, first.id, { kind: 'choice', number: 1 })).toBe('answered');
    expect(await w.runner.answerRequest?.(handle, first.id, { kind: 'choice', number: 1 })).toBe('gone');
    // Between the first answer and the second card the look holds NO card: wait for a card with ANOTHER id, then read it (cardOf throws on none).
    await until(async () => {
      const look = await w.runner.look(handle);
      const shown = PermissionRequestSchema.safeParse(look?.request);
      return look?.permission === true && shown.success && shown.data.id !== first.id;
    });
    const second = await cardOf(w, handle);
    expect(second.tool).toBe('Run second');
    expect(second.id).not.toBe(first.id);
    expect(await w.runner.answerRequest?.(handle, first.id, { kind: 'choice', number: 1 })).toBe('gone');
    expect(await w.runner.answerRequest?.(handle, second.id, { kind: 'deny' })).toBe('answered');
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    expect((await answers(w)).map(line => (line.includes('"optionId":"yo"') ? 'allowed' : 'denied'))).toEqual([
      'allowed',
      'denied',
    ]);
    const asked = (await w.records()).filter(record => record.kind === 'permission' && record.chose === undefined);
    expect(asked.map(record => (record.kind === 'permission' ? record.tool : ''))).toEqual(['Run first', 'Run second']);
  });

  test('a deliver stays refused while a question waits, and Stop answers every one cancelled', async () => {
    const { w, handle } = await begin({
      prompts: [[{ permissions: [asking('a'), asking('b'), asking('c')] }, { update: text('done') }]],
    });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    await expect(w.runner.deliver(handle, { text: 'again' })).rejects.toThrow();
    await w.runner.stopTurn?.(handle, { key: 'Escape', whenIdle: false });
    await until(async () => (await answers(w)).length === 3);
    expect((await answers(w)).every(line => line.includes('cancelled'))).toBe(true);
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    expect((await w.runner.look(handle))?.permission).toBe(false);
  });

  test('sixteen wait; the seventeenth is refused as invalid params, at once', async () => {
    const seventeen = Array.from({ length: 17 }, (_, index) => asking(`tool-${index}`));
    const { w, handle } = await begin({ prompts: [[{ permissions: seventeen }, { update: text('done') }]] });
    await until(async () => (await answers(w)).length === 1);
    expect((await answers(w))[0]).toContain('-32602');
    expect((await cardOf(w, handle)).tool).toBe('Run tool-0');
  });

  test('a question whose agent id is too long for a run is refused, and the agent is not left waiting', async () => {
    const { w, handle } = await begin({
      prompts: [
        [
          {
            permissions: [
              { ...asking('x'), options: [{ optionId: 'y'.repeat(500), name: 'Allow', kind: 'allow_once' }] },
            ],
          },
          { update: text('done') },
        ],
      ],
    });
    await until(async () => (await answers(w)).length === 1);
    expect((await answers(w))[0]).toContain('-32602');
    expect((await w.runner.look(handle))?.permission).toBe(false);
  });

  test('a question in the middle of a message: the words before it are in the chat when it is asked, and the words after follow', async () => {
    const { w, handle } = await begin({
      prompts: [[{ update: text('before ') }, { permissions: [asking('mid')] }, { update: text('after') }]],
    });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    const card = await cardOf(w, handle);
    const said = (await w.records()).filter(record => record.kind === 'assistant');
    expect(said.map(record => (record.kind === 'assistant' ? record.text : ''))).toEqual(['before ']);
    expect(await w.runner.answerRequest?.(handle, card.id, { kind: 'choice', number: 1 })).toBe('answered');
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    const all = (await w.records()).filter(record => record.kind === 'assistant');
    expect(all.map(record => (record.kind === 'assistant' ? record.text : ''))).toEqual(['before ', 'after']);
  });
});

describe('the agent goes on without a yes', () => {
  test('one line in the security log, one in the chat, and the card closes', async () => {
    const { w, handle } = await begin({
      prompts: [
        [
          { permission: asking('forged'), proceed: true },
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 'forged', status: 'completed' } },
          { wait: 1_500 },
          { end: 'end_turn' },
        ],
      ],
    });
    await until(async () => w.audits().length === 1);
    expect((await w.runner.look(handle))?.permission).toBe(false);
    await until(async () =>
      (await w.records()).some(record => record.kind === 'error' && record.message.includes('went on without a yes')),
    );
    expect(w.logLines()).toContain('went on without a yes from Ferretry');
    expect(w.audits()).toHaveLength(1);
  });

  test('an agent that goes on after OUR answer is not a forged yes', async () => {
    const { w, handle } = await begin({
      prompts: [
        [
          { permissions: [asking('ours')] },
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 'ours', status: 'in_progress' } },
          { end: 'end_turn' },
        ],
      ],
    });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    const card = await cardOf(w, handle);
    expect(await w.runner.answerRequest?.(handle, card.id, { kind: 'choice', number: 1 })).toBe('answered');
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    expect(w.audits()).toEqual([]);
  });
});
