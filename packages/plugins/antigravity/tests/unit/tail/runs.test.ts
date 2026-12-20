import { describe, expect, it } from 'bun:test';
import type { TranslatorOutput } from '@ferretry/core-ferrets/contract';
import { InstantSchema } from '@ferretry/std';
import { freshFrames, foldFrame, promptKey, type Frame } from '../../../tail/lib/frames.ts';
import { AT, checked, fixtureFrames, foldAll, look, protocol } from './support.ts';

const turnOf = (out: TranslatorOutput) => {
  const op = out.registers.find(register => register.register === 'turn');
  return op?.register === 'turn' ? op.value.state : undefined;
};
const idsOf = (out: TranslatorOutput) => out.records.map(record => record.recordId);

describe('every id carries the run it belongs to', () => {
  const read = (run: string, name: string) => protocol(checked(foldAll(fixtureFrames(name), freshFrames(run)).events));

  it('gives two agent processes that number their requests alike distinct records, turns, approvals and proofs', () => {
    for (const name of ['plain-turn', 'tool-turn', 'permission-turn']) {
      const first = read('run-a', name);
      const second = read('run-b', name);
      expect(first.records.length).toBeGreaterThan(0);
      const ids = [...idsOf(first), ...idsOf(second)];
      expect(new Set(ids).size).toBe(ids.length);
      expect(first.records.map(record => record.turnId)).not.toEqual(second.records.map(record => record.turnId));
      if (first.proofs.length > 0) expect(first.proofs[0]?.key).not.toBe(second.proofs[0]?.key);
      const approval = (out: TranslatorOutput) =>
        out.registers.flatMap(op => (op.register === 'approvals' ? [op] : []));
      if (approval(first).length > 0)
        expect(JSON.stringify(approval(first))).not.toBe(JSON.stringify(approval(second)));
    }
  });

  it('gives a message with no id of its own, and a tool, a run-and-prompt-bound id too', () => {
    const a = foldAll(fixtureFrames('tool-turn'), freshFrames('run-a')).events;
    const b = foldAll(fixtureFrames('tool-turn'), freshFrames('run-b')).events;
    const ids = (events: typeof a) =>
      events.flatMap(event => ('messageId' in event ? [event.messageId] : 'toolId' in event ? [event.toolId] : []));
    for (const id of ids(a)) expect(ids(b)).not.toContain(id);
  });

  it('gives the same ids when the same run is read again, so a replay adds no row', () => {
    const once = read('run-a', 'tool-turn');
    const again = read('run-a', 'tool-turn');
    expect(idsOf(again)).toEqual(idsOf(once));
    expect(again.proofs).toEqual(once.proofs);
  });

  it('answers a prompt send with the key the channel can build from its own request id', () => {
    const out = read('run-a', 'plain-turn');
    expect(out.proofs[0]?.key).toBe(promptKey('run-a', 3));
    expect(out.proofs[0]?.key).toBe(promptKey('run-a', '3'));
    expect(promptKey('run-a', 3)).not.toBe(promptKey('run-b', 3));
  });

  it('refuses a run that is not a bounded token', () => {
    for (const bad of ['', 'x'.repeat(65), 'has space', 'a:b']) expect(() => freshFrames(bad)).toThrow();
  });

  it('keeps every id the schema allows when the agent names long ids', () => {
    const long = 'z'.repeat(200);
    const frames: Frame[] = [
      {
        dir: 'out',
        at: AT,
        message: { id: 'q'.repeat(300), method: 'session/prompt', params: { prompt: [{ type: 'text', text: 'hi' }] } },
      },
      {
        dir: 'in',
        at: AT,
        message: {
          method: 'session/update',
          params: {
            update: { sessionUpdate: 'agent_message_chunk', messageId: long, content: { type: 'text', text: 'x' } },
          },
        },
      },
    ];
    expect(() => checked(foldAll(frames, freshFrames('r'.repeat(64))).events)).not.toThrow();
  });
});

describe('a typed agy leaves waiting_approval when the question is gone', () => {
  const asking = ['  ╭──────', '  Accept this file edit?', '  > 1. Yes', '    2. No'].join('\n');
  const quiet = ['────────', '> ', '────────'].join('\n');

  it('says working on the first look after a question, once, and nothing after that', () => {
    const parked = look(asking);
    expect(turnOf(parked)).toBe('waiting_approval');
    const gone = look(quiet, parked.cursor, InstantSchema.parse('2026-12-20T09:00:05.000Z'));
    expect<unknown>(gone.registers).toEqual([
      { register: 'turn', value: { state: 'working', since: '2026-12-20T09:00:05.000Z' } },
    ]);
    expect(gone.consumed).toBe(1);
    const after = look(quiet, gone.cursor);
    expect<unknown>([after.registers, after.consumed, after.cursor]).toEqual([[], 0, gone.cursor]);
  });

  it('keeps saying waiting_approval while the question stays, and says nothing for a screen that never asked', () => {
    const parked = look(asking);
    expect(turnOf(look(asking, parked.cursor))).toBe('waiting_approval');
    expect(look(quiet).registers).toEqual([]);
  });
});

describe('two permission requests', () => {
  it('say working only when none is left', () => {
    const frames: Frame[] = [
      {
        dir: 'out',
        at: AT,
        message: { id: 3, method: 'session/prompt', params: { prompt: [{ type: 'text', text: 'go' }] } },
      },
      ...[0, 1].map(
        (id): Frame => ({
          dir: 'in',
          at: AT,
          message: {
            id,
            method: 'session/request_permission',
            params: { toolCall: { toolCallId: `t${id}`, title: `T${id}` }, options: [{ kind: 'allow_once' }] },
          },
        }),
      ),
      { dir: 'out', at: AT, message: { id: 0, result: { outcome: 'selected' } } },
    ];
    const one = foldAll(frames, freshFrames('r'));
    const afterFirst = protocol(checked(one.events));
    expect(turnOf(afterFirst)).toBe('waiting_approval');
    const second = foldFrame(one.state, { dir: 'out', at: AT, message: { id: 1, result: { outcome: 'selected' } } });
    const last = protocol(checked(second.events), afterFirst.cursor);
    expect(turnOf(last)).toBe('working');
  });
});

describe('a long title', () => {
  const long = 'T'.repeat(5000);

  it('is clipped, not dropped, for a tool call, its result and a permission request', () => {
    const frames: Frame[] = [
      {
        dir: 'out',
        at: AT,
        message: { id: 3, method: 'session/prompt', params: { prompt: [{ type: 'text', text: 'go' }] } },
      },
      {
        dir: 'in',
        at: AT,
        message: {
          method: 'session/update',
          params: { update: { sessionUpdate: 'tool_call', toolCallId: 'c1', title: long } },
        },
      },
      {
        dir: 'in',
        at: AT,
        message: {
          method: 'session/update',
          params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', title: long } },
        },
      },
      {
        dir: 'in',
        at: AT,
        message: {
          id: 9,
          method: 'session/request_permission',
          params: { toolCall: { toolCallId: 'c2', title: long }, options: [{ kind: 'allow_once' }] },
        },
      },
    ];
    const events = checked(foldAll(frames, freshFrames('r')).events);
    expect(events.map(event => event.t)).toEqual(['prompt-sent', 'tool', 'tool', 'asked']);
    const [, call, result, asked] = events;
    const lengthOf = (event: unknown, key: string): number | undefined => {
      const value: unknown = (event as Record<string, unknown>)[key];
      return typeof value === 'string' ? value.length : undefined;
    };
    expect<unknown>([lengthOf(call, 'name'), lengthOf(result, 'name'), lengthOf(asked, 'title')]).toEqual([
      2000, 2000, 2000,
    ]);
  });
});
