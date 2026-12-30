import { describe, expect, test } from 'bun:test';
import {
  codexBackground,
  footerTerminals,
  lastTurnOf,
  lastTurnWord,
  MAX_SUBAGENT_DEPTH,
  rolloutRows,
  subagentsOf,
  turnWords,
  type RolloutReader,
} from '../../daemon/lib/background-work.ts';

/** What runs in a Codex helper's background: its footer, and the rollouts of the sub-agents its own rollout names. */

const line = (type: string, payload: Record<string, unknown>) => JSON.stringify({ type, payload });
const text = (...lines: string[]) => `${lines.join('\n')}\n`;
const started = line('event_msg', { type: 'task_started', turn_id: 't' });
const ended = line('event_msg', { type: 'task_complete', turn_id: 't' });
const aborted = line('event_msg', { type: 'turn_aborted', turn_id: 't' });
const spawn = (call: string, agent?: string) => [
  line('response_item', { type: 'function_call', name: 'spawn_agent', call_id: call, arguments: '{}' }),
  ...(agent === undefined
    ? []
    : [
        line('response_item', {
          type: 'function_call_output',
          call_id: call,
          output: JSON.stringify({ agent_id: agent }),
        }),
      ]),
];
const reader = (main: string | undefined, children: Record<string, string | undefined> = {}): RolloutReader => ({
  main: async () => main,
  child: async id => children[id],
});
const ask = async (main: string | undefined, children: Record<string, string | undefined> = {}, screen = 'ready') =>
  await codexBackground({ screen, read: reader(main, children) });

describe('Codex’s footer', () => {
  test('names the background terminals running, and none when it names none', () => {
    expect(footerTerminals('gpt · 2 background terminals running')).toBe(2);
    expect(footerTerminals('1 Background Terminal running')).toBe(1);
    expect(footerTerminals('nothing here')).toBe(0);
  });
});

describe('a helper with no sub-agents', () => {
  test('is none when the footer names nothing and its rollout names no sub-agent', async () => {
    expect(await ask(text(started, ended))).toBe('none');
  });

  test('is some while the footer names a background terminal, even with the rollout unreadable', async () => {
    expect(await ask(undefined, {}, '1 background terminal running')).toBe('some');
  });

  test('is unknown when the screen or the rollout cannot be read', async () => {
    expect(await codexBackground({ screen: undefined, read: reader(text(ended)) })).toBe('unknown');
    expect(await ask(undefined)).toBe('unknown');
    expect(await codexBackground({ screen: 'ready', read: undefined })).toBe('unknown');
    expect(
      await codexBackground({
        screen: 'ready',
        read: { main: async () => Promise.reject(new Error('x')), child: async () => undefined },
      }),
    ).toBe('unknown');
  });
});

describe('a helper that started a sub-agent', () => {
  test('is some while the sub-agent’s last word is "started"', async () => {
    expect(await ask(text(...spawn('c1', 'a1'), ended), { a1: text(started) })).toBe('some');
  });

  test('is none once the sub-agent ended, and asked like any other helper', async () => {
    expect(await ask(text(...spawn('c1', 'a1'), ended), { a1: text(started, ended) })).toBe('none');
    expect(await ask(text(...spawn('c1', 'a1'), ended), { a1: text(started, aborted) })).toBe('none');
  });

  test('is some again when the sub-agent was sent input after it ended (started last)', async () => {
    expect(await ask(text(...spawn('c1', 'a1'), ended), { a1: text(started, ended, started) })).toBe('some');
  });

  test('is unknown when the sub-agent’s file is missing, odd, or says nothing about its turns', async () => {
    expect(await ask(text(...spawn('c1', 'a1')), {})).toBe('unknown');
    expect(await ask(text(...spawn('c1', 'a1')), { a1: 'not json at all' })).toBe('unknown');
    expect(await ask(text(...spawn('c1', 'a1')), { a1: text(line('response_item', { type: 'message' })) })).toBe(
      'unknown',
    );
  });

  test('is unknown when a spawn has no answer or an answer without an id', async () => {
    expect(await ask(text(...spawn('c1')))).toBe('unknown');
    expect(
      await ask(
        text(...spawn('c1'), line('response_item', { type: 'function_call_output', call_id: 'c1', output: 'oops' })),
      ),
    ).toBe('unknown');
  });

  test('reads the sub-agent’s id from a collab event as well as from the spawn’s answer', async () => {
    const collab = line('event_msg', { type: 'collab_agent_spawn_end', receiver_thread_ids: ['b1', 'b2'] });
    expect(await ask(text(collab), { b1: text(started, ended), b2: text(started) })).toBe('some');
    expect(await ask(text(collab), { b1: text(started, ended), b2: text(started, ended) })).toBe('none');
  });

  test('is unknown for a tool that opens a thread by a means this does not follow', async () => {
    const make = line('response_item', { type: 'function_call', name: 'mcp__codex_tui__create_thread', call_id: 'x' });
    const fork = line('response_item', { type: 'function_call', name: 'fork_thread', call_id: 'y' });
    expect(await ask(text(make, ended))).toBe('unknown');
    expect(await ask(text(fork, ended))).toBe('unknown');
  });

  test('follows a nested sub-agent to a fixed depth, and says unknown past it', async () => {
    const chain: Record<string, string> = { a1: text(...spawn('c2', 'a2'), started, ended), a2: text(started) };
    expect(await ask(text(...spawn('c1', 'a1'), ended), chain)).toBe('some');
    chain.a2 = text(started, ended);
    expect(await ask(text(...spawn('c1', 'a1'), ended), chain)).toBe('none');
    // MAX_SUBAGENT_DEPTH levels are followed; one more is unknown.
    const deep: Record<string, string> = {};
    for (let level = 1; level <= MAX_SUBAGENT_DEPTH + 1; level += 1)
      deep[`a${level}`] = text(...spawn(`c${level + 1}`, `a${level + 1}`), started, ended);
    expect(await ask(text(...spawn('c1', 'a1'), ended), deep)).toBe('unknown');
  });

  test('is some even when another sub-agent cannot be read (some wins over unknown)', async () => {
    expect(await ask(text(...spawn('c1', 'a1'), ...spawn('c2', 'a2'), ended), { a2: text(started) })).toBe('some');
  });

  test('sees a spawn that only a compaction still holds', () => {
    const inside = { type: 'function_call', name: 'spawn_agent', call_id: 'k1' };
    const output = { type: 'function_call_output', call_id: 'k1', output: JSON.stringify({ agent_id: 'z9' }) };
    const compact = line('compacted', { replacement_history: [inside, output] });
    expect([...subagentsOf(rolloutRows(compact)).ids]).toEqual(['z9']);
  });
});

describe('a rollout’s last word about its turns', () => {
  test('is the last of started, complete and aborted, and none when it has none', () => {
    expect(lastTurnWord(rolloutRows(text(started, ended)))).toBe('ended');
    expect(lastTurnWord(rolloutRows(text(started, ended, started)))).toBe('started');
    expect(lastTurnWord(rolloutRows(text(line('response_item', { type: 'message' }))))).toBeUndefined();
  });

  test('tells a turn that ran to its end from one that was cut off', () => {
    const aborted = line('event_msg', { type: 'turn_aborted', reason: 'interrupted' });
    expect(lastTurnOf(rolloutRows(text(started, ended)))).toBe('completed');
    expect(lastTurnOf(rolloutRows(text(started, ended, started, aborted)))).toBe('aborted');
    expect(lastTurnWord(rolloutRows(text(started, aborted)))).toBe('ended');
    expect(lastTurnOf(rolloutRows(text(started, aborted, started)))).toBe('started');
    expect(lastTurnOf([])).toBeUndefined();
  });

  test('stands at the byte its line begins at, beside the last turn that was cut off', () => {
    const cut = JSON.stringify({ timestamp: 'T1', type: 'event_msg', payload: { type: 'turn_aborted', turn_id: 'a' } });
    const said = line('response_item', { type: 'message', text: 'é says "task_complete"' });
    const before = text(started, cut);
    const bytes = new TextEncoder().encode(
      `${before}${text(started, said)}{"type":"event_msg","payload":{"type":"task_comp`,
    );
    const at = Buffer.byteLength(before);

    expect(turnWords(bytes, 0)).toEqual({ last: 'started', at, cut: 'T1 a' });
    // A piece from the middle of the file: its first line is a rest of one and says nothing, and places count from the file's start.
    expect(turnWords(bytes.subarray(3), 1_003)).toEqual({ last: 'started', at: 1_000 + at, cut: 'T1 a' });
    expect(turnWords(new TextEncoder().encode(text(said)), 50)).toEqual({ at: 50 });
    expect(turnWords(new Uint8Array(), 0)).toEqual({ at: 0 });
  });

  test('leaves out a line that is not a record, such as one being written', () => {
    expect(rolloutRows(`${started}\n{"type":"event_msg","payl`)).toHaveLength(1);
  });
});
