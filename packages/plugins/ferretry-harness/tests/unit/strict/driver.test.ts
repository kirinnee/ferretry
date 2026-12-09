import { describe, expect, it } from 'bun:test';
import type { ModeDeps, ModelMessage, ModelRequest, ToolHost, Usage } from '../../../contract/index.ts';
import { ProviderError } from '../../../contract/index.ts';
import { calculateCeiling } from '../../../agent/modes/strict/compaction/ceiling.ts';
import { strictMode } from '../../../agent/modes/strict/driver.ts';
import { CLEARED_OUTPUT } from '../../../agent/modes/strict/prune.ts';
import { FILLED, ofTokens, signal } from './support.ts';

const usage = (input: number, output = 0): Usage => ({ input, output, cacheRead: 0, cacheWrite: 0 });

interface Fake {
  readonly deps: ModeDeps;
  readonly requests: ModelRequest[];
}

const fake = (opts: { context?: number; compactAt?: number; reply?: () => Promise<{ text: string }> } = {}): Fake => {
  const requests: ModelRequest[] = [];
  const deps: ModeDeps = {
    env: {
      sessionId: 'sess',
      mode: 'strict',
      cwd: '/work',
      home: '/home/agent',
      model: 'claude-opus-5-5',
      platform: 'linux',
      date: '2026-12-08',
      git: { root: '/work' },
      skills: [],
      readableRoots: [],
    },
    model: { apiId: 'claude-opus-5-5', providerId: 'anthropic', limit: { context: opts.context ?? 200_000 } },
    summarize: async request => {
      requests.push(request);
      const reply = opts.reply === undefined ? { text: FILLED } : await opts.reply();
      return { text: reply.text, finish: 'end', usage: usage(10, 5) };
    },
    ...(opts.compactAt === undefined ? {} : { compactAt: opts.compactAt }),
    readInstructions: async () => [{ path: '/work/AGENTS.md', scope: 'project', text: 'Be careful.' }],
    now: () => 1_000,
    shellEnv: {},
    secretVars: [],
  };
  return { deps, requests };
};

const TOTALS = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
const ask = (text: string): ModelMessage => ({ role: 'user', content: text });
const call = (id: string): ModelMessage => ({
  role: 'assistant',
  parts: [{ type: 'tool-call', id, name: 'read', input: { path: id } }],
});
const result = (id: string, text: string): ModelMessage => ({ role: 'tool', callId: id, text });

const text = (message: ModelMessage | undefined): string => {
  if (message === undefined || message.role !== 'user') return '';
  return typeof message.content === 'string'
    ? message.content
    : message.content.map(part => (part.type === 'text' ? part.text : '')).join('\n');
};

describe('strictMode', () => {
  it('builds the system prompt: family prompt, environment, instruction files', async () => {
    const mode = strictMode(fake().deps);
    const system = await mode.system(fake().deps.env);
    expect(system).toContain('<env>');
    expect(system).toContain('Working directory: /work');
    expect(system).toContain('Instructions from: /work/AGENTS.md\nBe careful.');
  });

  it('compacts exactly at the ceiling on measured usage, and not one token below', async () => {
    const window = 100_000;
    const ceiling = calculateCeiling({ context: window });
    const run = async (measured: number): Promise<{ before?: number; requests: number; first?: string }> => {
      const { deps, requests } = fake({ context: window });
      const mode = strictMode(deps);
      const ready = await mode.prepareCall({
        turn: 1,
        totals: TOTALS,
        messages: [ask('start')],
        step: 1,
        maxSteps: 50,
        signal: signal(),
      });
      const next = await mode.prepareCall({
        turn: 1,
        totals: TOTALS,
        messages: [...ready.messages, call('a'), result('a', 'one')],
        step: 2,
        maxSteps: 50,
        signal: signal(),
        lastUsage: usage(measured),
      });
      return {
        ...(next.compaction === undefined ? {} : { before: next.compaction.tokensBefore }),
        requests: requests.length,
        first: text(next.messages[0]),
      };
    };
    // what the call adds to the provider's own count (the answered tool call's result), read off one compaction
    const probe = await run(ceiling);
    expect(probe.before).toBeDefined();
    const extra = (probe.before ?? 0) - ceiling;
    const at = await run(ceiling - extra);
    expect(at.before).toBe(ceiling);
    expect(at.requests).toBe(1);
    expect(at.first).toContain('<conversation-checkpoint>');
    const below = await run(ceiling - extra - 1);
    expect(below.before).toBeUndefined();
    expect(below.requests).toBe(0);
  });

  it('a lower compactAt makes the call compact sooner, a higher one changes nothing', async () => {
    const run = async (compactAt: number): Promise<boolean> => {
      const { deps } = fake({ context: 400_000, compactAt });
      const mode = strictMode(deps);
      const a = await mode.prepareCall({
        turn: 1,
        totals: TOTALS,
        messages: [ask('s'), call('a'), result('a', 'x'), ask('more')],
        step: 1,
        maxSteps: 50,
        signal: signal(),
      });
      const b = await mode.prepareCall({
        turn: 1,
        totals: TOTALS,
        messages: [...a.messages, call('b'), result('b', 'y')],
        step: 2,
        maxSteps: 50,
        signal: signal(),
        lastUsage: usage(150_000),
      });
      return b.compaction !== undefined;
    };
    expect(await run(100_000)).toBe(true);
    expect(await run(390_000)).toBe(false);
  });

  it('does not stack reminders: the loop keeps what it was handed, and the next call starts from the clean history', async () => {
    const { deps } = fake();
    const mode = strictMode(deps);
    const calls: ModelMessage[][] = [];
    let history: ModelMessage[] = [ask('hello')];
    for (let step = 1; step <= 3; step += 1) {
      const prepared = await mode.prepareCall({
        turn: 1,
        totals: TOTALS,
        messages: history,
        step,
        maxSteps: 50,
        signal: signal(),
      });
      calls.push([...prepared.messages]);
      history = [...prepared.messages, call(`c${step}`), result(`c${step}`, `out ${step}`)];
    }
    const sizes = calls.map(messages => messages.length);
    expect(sizes).toEqual([1, 3, 5]);
    expect(text(calls[2]?.[0])).toBe('hello');
  });

  it('prunes old tool output after a turn and hands the cleared text back', async () => {
    const { deps } = fake();
    const mode = strictMode(deps);
    let history: ModelMessage[] = [ask('t1')];
    const turn = async (prompt: string, ids: string[]): Promise<void> => {
      history = [...history, ...(history.length === 1 && prompt === 't1' ? [] : [ask(prompt)])];
      for (const id of ids) {
        const prepared = await mode.prepareCall({
          turn: 1,
          totals: TOTALS,
          messages: history,
          step: 1,
          maxSteps: 50,
          signal: signal(),
        });
        history = [...prepared.messages, call(id), result(id, ofTokens(30_000))];
      }
      await mode.afterTurn?.({ turn: 1, totals: TOTALS, elapsedMs: 0 });
    };
    await turn('t1', ['a', 'b']);
    await turn('t2', ['c']);
    await turn('t3', ['d']);
    const prepared = await mode.prepareCall({
      turn: 1,
      totals: TOTALS,
      messages: history,
      step: 1,
      maxSteps: 50,
      signal: signal(),
    });
    const outputs = prepared.messages.filter(message => message.role === 'tool').map(message => message.text);
    expect(outputs.includes(CLEARED_OUTPUT)).toBe(true);
    expect(outputs.at(-1)).not.toBe(CLEARED_OUTPUT);
  });

  it('compactNow answers a context-length error with the checkpoint and its sizes', async () => {
    const { deps, requests } = fake();
    const mode = strictMode(deps);
    expect(await mode.compactNow(signal())).toBeUndefined();
    const first = await mode.prepareCall({
      turn: 1,
      totals: TOTALS,
      messages: [
        ask('s'),
        call('a'),
        result('a', ofTokens(20_000)),
        ask('next'),
        call('b'),
        result('b', ofTokens(20_000)),
      ],
      step: 1,
      maxSteps: 50,
      signal: signal(),
    });
    const compacted = await mode.compactNow(signal());
    expect(compacted?.compaction.trigger).toBe('overflow');
    expect(compacted?.compaction.tokensBefore).toBeGreaterThan(compacted?.compaction.tokensAfter ?? Infinity);
    expect(text(compacted?.messages[0])).toContain('<conversation-checkpoint>');
    expect(requests.length).toBe(1);
    expect(first.messages.length).toBeGreaterThan(1);
  });

  it('turns a provider context-length error into a smaller summary attempt', async () => {
    let calls = 0;
    const { deps, requests } = fake({
      reply: async () => {
        calls += 1;
        if (calls === 1) throw new ProviderError('too long', 'context-length');
        return { text: FILLED };
      },
    });
    const mode = strictMode(deps);
    await mode.prepareCall({
      turn: 1,
      totals: TOTALS,
      messages: [ask('s'), call('a'), result('a', ofTokens(20_000))],
      step: 1,
      maxSteps: 50,
      signal: signal(),
    });
    const compacted = await mode.compactNow(signal());
    expect(compacted).toBeDefined();
    expect(requests.length).toBe(2);
    expect(requests[0]?.tools).toEqual([]);
  });

  it('on the loop’s last step adds the last-step prompt to the call and asks for no tool call; before it, neither', async () => {
    const { deps } = fake();
    const mode = strictMode(deps);
    const call = (step: number) =>
      mode.prepareCall({ turn: 1, totals: TOTALS, messages: [ask('hi')], step, maxSteps: 50, signal: signal() });
    const early = await call(49);
    expect(early.toolChoice).toBeUndefined();
    expect(JSON.stringify(early.messages)).not.toContain('MAXIMUM STEPS REACHED');
    const last = await call(50);
    expect(last.toolChoice).toBe('none');
    expect(JSON.stringify(last.messages)).toContain('MAXIMUM STEPS REACHED');
    // The reminder rides the call only: the next, earlier step starts from history without it.
    expect((await call(1)).toolChoice).toBeUndefined();
  });

  it('hides the tools upstream leaves out and keeps the rest', () => {
    const host: ToolHost = {
      list: () =>
        ['read', 'task', 'mcp__x__y'].map(name => ({ name, description: '', input: {}, kind: 'other' as const })),
      call: async () => ({ ok: true, text: 'ran' }),
    };
    expect(
      strictMode(fake().deps)
        .tools(host)
        .list()
        .map(spec => spec.name),
    ).toEqual(['read', 'mcp__x__y']);
  });
});
