import { describe, expect, test } from 'bun:test';
import type { DecisionAnswer, DecisionRequest } from '../../contract/index.ts';
import {
  type CommandDecidePorts,
  commandRequest,
  decideCommand,
  REFUSAL_HINTS,
  TASK_SHOWN_LIMIT,
} from '../../daemon/lib/index.ts';
import type { DecisionTier } from '../../daemon/lib/decisions.ts';

/** Who decides a command the rules left open: the API may only say no; only the smart model may say yes; nobody means no opinion. */

type Reply = DecisionAnswer | null | Error;
const wake: DecisionAnswer = { verdict: 'wake', confidence: 0.95 };
const quiet: DecisionAnswer = { verdict: 'quiet', confidence: 0.95 };

function rig(replies: { api: Reply; smart: Reply }) {
  const asked: { tier: DecisionTier; request: DecisionRequest }[] = [];
  const ports: CommandDecidePorts = {
    ask: async (request, tier) => {
      asked.push({ tier, request });
      const reply = replies[tier];
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  return { ports, asked };
}

describe('the question every tier is asked', () => {
  test('is the command and the task, with a kind and counts as facts and "yes" meaning NOT safe', () => {
    const request = commandRequest({ command: 'cargo test', task: ' run the tests ' });
    expect(request.case).toBe('command');
    expect(request.text).toBe('Command: cargo test\nTask: run the tests');
    expect(request.context.facts).toEqual({ kind: 'shell', commandLength: 10, taskKnown: true });
    expect(request.context.question).toContain('unsafe or unclear');
  });

  test('has no task line when the task is unknown or blank, and clips a long task', () => {
    expect(commandRequest({ command: 'x' }).text).toBe('Command: x');
    expect(commandRequest({ command: 'x', task: '   ' }).context.facts).toMatchObject({ taskKnown: false });
    expect(commandRequest({ command: 'x', task: 'a'.repeat(TASK_SHOWN_LIMIT + 50) }).text).toHaveLength(
      'Command: x\nTask: '.length + TASK_SHOWN_LIMIT,
    );
  });
});

describe('the order of deciders', () => {
  test('the API saying NO refuses by itself, as jev, and the smart model is never asked', async () => {
    const { ports, asked } = rig({ api: wake, smart: quiet });
    expect(await decideCommand(ports, { command: 'frobnicate' })).toEqual({
      safe: false,
      kind: 'other',
      hint: REFUSAL_HINTS.other,
      by: 'jev',
    });
    expect(asked.map(each => each.tier)).toEqual(['api']);
  });

  test('the API saying SAFE is not enough for a Yes: the smart model decides, and its yes is by llm', async () => {
    const { ports, asked } = rig({ api: quiet, smart: quiet });
    expect(await decideCommand(ports, { command: 'frobnicate' })).toEqual({ safe: true, by: 'llm' });
    expect(asked.map(each => each.tier)).toEqual(['api', 'smart']);
    expect(asked[0]?.request).toEqual(asked[1]?.request);
  });

  test('the smart model saying NO refuses, as llm', async () => {
    const { ports } = rig({ api: quiet, smart: wake });
    expect(await decideCommand(ports, { command: 'frobnicate' })).toMatchObject({
      safe: false,
      kind: 'other',
      by: 'llm',
    });
  });

  test('an API with no answer hands on to the smart model', async () => {
    const { ports, asked } = rig({ api: null, smart: quiet });
    expect(await decideCommand(ports, { command: 'frobnicate' })).toEqual({ safe: true, by: 'llm' });
    expect(asked.map(each => each.tier)).toEqual(['api', 'smart']);
  });
});

describe('nobody answered is no opinion, never a yes', () => {
  test('no API answer and no smart answer leaves the rules to stand', async () => {
    const { ports } = rig({ api: null, smart: null });
    expect(await decideCommand(ports, { command: 'frobnicate' })).toBeUndefined();
  });

  test('an API that only said safe, and a smart model that said nothing, is no yes', async () => {
    const { ports } = rig({ api: quiet, smart: null });
    expect(await decideCommand(ports, { command: 'frobnicate' })).toBeUndefined();
  });

  test('a port that throws is no answer: the API failing hands on, the smart model failing is no opinion', async () => {
    expect(await decideCommand(rig({ api: new Error('down'), smart: quiet }).ports, { command: 'x' })).toEqual({
      safe: true,
      by: 'llm',
    });
    expect(await decideCommand(rig({ api: quiet, smart: new Error('down') }).ports, { command: 'x' })).toBeUndefined();
    expect(
      await decideCommand(rig({ api: new Error('a'), smart: new Error('b') }).ports, { command: 'x' }),
    ).toBeUndefined();
  });
});
