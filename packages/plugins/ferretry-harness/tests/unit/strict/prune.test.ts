import { describe, expect, it } from 'bun:test';
import {
  CLEARED_OUTPUT,
  PRUNE_MINIMUM,
  PRUNE_PROTECT,
  PRUNE_PROTECTED_TOOLS,
  prune,
} from '../../../agent/modes/strict/prune.ts';
import type { Message } from '../../../agent/modes/strict/model.ts';
import { assistant, ofTokens, text, tool, user } from './support.ts';

/** One user turn: a prompt and an assistant message with one tool result of `size` tokens. */
const turn = (n: number, size: number, name = 'read'): readonly Message[] => [
  user(`u${n}`, `ask ${n}`),
  assistant(`a${n}`, [tool(`c${n}`, name, ofTokens(size))]),
];
const compactedIds = (messages: readonly Message[]): string[] =>
  messages.flatMap(m =>
    m.parts.flatMap(p =>
      p.type === 'tool' && p.state.status === 'completed' && p.state.compactedAt !== undefined ? [p.callId] : [],
    ),
  );

/** The two newest user turns are never pruned (upstream skips until it has passed the second-newest user message). */
const tail = [...turn(98, 1), ...turn(99, 1)];

describe('prune', () => {
  it('should state the upstream thresholds', () => {
    expect(PRUNE_PROTECT).toBe(40_000);
    expect(PRUNE_MINIMUM).toBe(20_000);
    expect(PRUNE_PROTECTED_TOOLS).toEqual(['skill']);
    expect(CLEARED_OUTPUT).toBe('[Old tool result content cleared]');
  });

  it('should keep the newest 40 000 tokens of output and clear older ones once that frees more than 20 000', () => {
    const out = prune([...turn(1, 10_000), ...turn(2, 15_000), ...turn(3, 15_000), ...turn(4, 15_000), ...tail], 123);
    // c4 15k, c3 30k stay; c2 reaches 45k and is pruned (15k), c1 reaches 55k and is pruned (10k): 25k > 20k.
    expect(compactedIds(out.messages)).toEqual(['c1', 'c2']);
    expect(out.freed).toBe(25_000);
    expect(out.count).toBe(2);
    expect(out.messages.flatMap(m => m.parts).find(p => p.type === 'tool' && p.callId === 'c1')).toMatchObject({
      state: { compactedAt: 123 },
    });
  });

  it('should keep exactly 40 000 tokens whole and clear nothing when the prunable part is not more than 20 000', () => {
    const messages = [...turn(1, 20_000), ...turn(2, 40_000), ...tail];
    const out = prune(messages, 1);
    expect(out.messages).toBe(messages);
    expect(out.freed).toBe(0);
  });

  it('should never touch the two newest user turns', () => {
    const messages = [...turn(1, 30_000), ...turn(2, 50_000), ...turn(3, 50_000)];
    expect(prune(messages, 1).freed).toBe(0);
    const more = [...turn(0, 50_000), ...messages];
    expect(compactedIds(prune(more, 1).messages)).toEqual(['c0']);
  });

  it('should skip protected tools without counting them', () => {
    const messages = [...turn(1, 16_000), ...turn(2, 60_000, 'skill'), ...turn(3, 25_000), ...tail];
    // c3 25k stays; the skill output is skipped; c1 (16k) crosses the line and frees only 16k, below the minimum.
    expect(prune(messages, 1).freed).toBe(0);
    expect(compactedIds(prune([...turn(0, 40_000), ...messages], 1).messages)).toEqual(['c0', 'c1']);
  });

  it('should stop at the first output that was already cleared', () => {
    const cleared: Message = assistant('a0', [tool('c0', 'read', ofTokens(50_000), { compactedAt: 5 })]);
    const messages = [user('u0', 'x'), cleared, ...turn(1, 30_000), ...turn(2, 30_000), ...turn(3, 30_000), ...tail];
    const out = prune(messages, 9);
    expect(compactedIds(out.messages)).toEqual(['c0', 'c1', 'c2']);
    expect(out.messages.flatMap(m => m.parts).find(p => p.type === 'tool' && p.callId === 'c0')).toMatchObject({
      state: { compactedAt: 5 },
    });
  });

  it('should stop at a summary message and ignore unfinished tools', () => {
    const summary: Message = assistant('s', [text('summary')], { summary: true });
    const pending: Message = assistant('ap', [
      { type: 'tool', tool: 'bash', callId: 'cp', input: {}, state: { status: 'running' } },
    ]);
    const messages = [
      ...turn(0, 90_000),
      user('us', 'compact'),
      summary,
      ...turn(1, 40_000),
      ...turn(2, 30_000),
      pending,
      ...tail,
    ];
    expect(compactedIds(prune(messages, 1).messages)).toEqual(['c1']);
  });

  it('should not edit the messages it was given', () => {
    const messages = [...turn(1, 30_000), ...turn(2, 30_000), ...turn(3, 30_000), ...tail];
    prune(messages, 1);
    expect(compactedIds(messages)).toEqual([]);
  });
});
