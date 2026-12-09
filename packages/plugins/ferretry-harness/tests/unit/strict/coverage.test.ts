import { describe, expect, it } from 'bun:test';
import type { ModeDeps, ModelMessage, ModelRequest, Usage } from '../../../contract/index.ts';
import { compact, ContextTooLongError } from '../../../agent/modes/strict/compaction/compact.ts';
import {
  flattenAndDropOldest,
  pinnedBudget,
  pinnedRequest,
  recentText,
} from '../../../agent/modes/strict/compaction/transcript.ts';
import { strictMode } from '../../../agent/modes/strict/driver.ts';
import type { InstructionFs } from '../../../agent/modes/strict/instructions.ts';
import { createStrictSession } from '../../../agent/modes/strict/session.ts';
import type { Message } from '../../../agent/modes/strict/model.ts';
import { assistant, FILLED, fakeProvider, MODEL, ofTokens, signal, text, user } from './support.ts';

const errorTool = (callId: string, error: string): Message['parts'][number] => ({
  type: 'tool',
  tool: 'bash',
  callId,
  input: { command: callId },
  state: { status: 'error', error },
});
const pendingTool = (callId: string): Message['parts'][number] => ({
  type: 'tool',
  tool: 'bash',
  callId,
  input: { command: callId },
  state: { status: 'pending' },
});

describe('the recent text of a checkpoint', () => {
  it('should show failed and unfinished tool calls, and leave reasoning out', () => {
    const messages = [
      user('u1', 'go'),
      assistant('a1', [{ type: 'reasoning', text: 'thinking' }, errorTool('c1', 'exit 1'), pendingTool('c2')]),
    ];
    const recent = recentText(messages, 'u1');
    expect(recent).toContain('[Tool error]: exit 1');
    expect(recent).toContain('[Assistant tool call]: bash({"command":"c2"})');
    expect(recent).not.toContain('thinking');
  });

  it('should pin the request even when the kept part already holds it, and nothing when no request exists', () => {
    const messages = [user('u1', 'go'), assistant('a1', [text('ok')])];
    expect(recentText(messages, 'u1')).toBe('[User]: go\n\n[Assistant]: ok');
    expect(pinnedRequest(messages, 100)).toBe('go');
    expect(recentText([assistant('a1', [text('ok')])], undefined)).toBe('');
    expect(pinnedRequest([assistant('a1', [text('ok')])], 100)).toBeUndefined();
  });

  it('should keep the request out of the recent text when nothing at all is kept', () => {
    const messages = [user('u1', 'do it'), assistant('a1', [text('ok')])];
    expect(pinnedRequest(messages, 100)).toBe('do it');
    expect(recentText(messages, undefined)).toBe('');
  });

  it('should clip a request over its budget to its head and tail, saying how much was left out', () => {
    const brief = `HEAD${'m'.repeat(1_000)}TAIL`;
    const clipped = pinnedRequest([user('u1', brief), assistant('a1', [text('ok')])], 25) ?? '';
    expect(clipped).toBe(`HEAD${'m'.repeat(46)}\n[… 908 characters omitted …]\n${'m'.repeat(46)}TAIL`);
  });

  it('should carry a pinned request from a previous checkpoint unchanged, never clipping it again', () => {
    const carried = 'HEAD\n[… 196000 characters omitted …]\nTAIL';
    const previous: Message = {
      id: 'ck',
      role: 'user',
      agent: 'build',
      parts: [text('x')],
      checkpoint: { summary: FILLED, recent: '', pinned: carried },
    };
    // a budget far below the carried text's length still leaves it, and its true note, as it was
    expect(pinnedRequest([previous, assistant('a1', [text('ok')])], 1)).toBe(carried);
    expect(pinnedRequest([previous], 10_000)).toBe(carried);
  });

  it('should keep a 200 000 character brief, and its true note, through two compactions', () => {
    const brief = `HEAD${'m'.repeat(199_992)}TAIL`;
    const first = pinnedRequest([user('u1', brief), assistant('a1', [text('ok')])], 1_000) ?? '';
    expect(first).toContain('[… 196000 characters omitted …]');
    const checkpoint = (pinned: string): Message => ({
      id: 'ck',
      role: 'user',
      agent: 'build',
      parts: [text('x')],
      checkpoint: { summary: FILLED, recent: '', pinned },
    });
    const second = pinnedRequest([checkpoint(first), assistant('a2', [text('more')])], 1_000);
    expect(second).toBe(first);
    expect(pinnedRequest([checkpoint(second ?? ''), assistant('a3', [text('more')])], 1_000)).toBe(first);
  });

  it('should keep a brief that the first compaction kept in its recent text through a second compaction', () => {
    const first: Message = {
      id: 'ck',
      role: 'user',
      agent: 'build',
      parts: [text('x')],
      checkpoint: {
        summary: FILLED,
        recent: '[User]: BRIEF\n\n[Assistant]: ok',
        pinned: pinnedRequest([user('u1', 'BRIEF')], 100),
      },
    };
    expect(pinnedRequest([first, assistant('a2', [text('more')])], 100)).toBe('BRIEF');
  });

  it('should take the least of 15 000 tokens and a quarter of the compaction ceiling for the pinned request', () => {
    expect(pinnedBudget(170_000)).toBe(15_000);
    expect(pinnedBudget(40_000)).toBe(10_000);
  });

  it('should carry nothing forward from a previous checkpoint that pinned no request', () => {
    const checkpoint: Message = {
      id: 'ck',
      role: 'user',
      agent: 'build',
      parts: [text('x')],
      checkpoint: { summary: FILLED, recent: '[Assistant]: older' },
    };
    expect(recentText([checkpoint, assistant('a1', [text('ok')])], 'a1')).toBe('[Assistant]: ok');
  });
});

describe('the summary transcript at each shortening level', () => {
  const long = 'e'.repeat(10_000);
  const messages = [
    user('u1', 'run it'),
    assistant('a1', [errorTool('c1', long)]),
    user('u2', 'again'),
    assistant('a2', [text('ok')]),
  ];

  it('should show a failed tool whole, then clipped, then omitted, oldest exchange first', () => {
    const whole = flattenAndDropOldest(messages, 100_000);
    expect(whole?.transcript).toContain(long);
    const clipped = flattenAndDropOldest(messages, 1_500);
    expect(clipped?.transcript).toContain('characters omitted');
    expect(clipped?.transcript).not.toContain(long);
    const omitted = flattenAndDropOldest(messages, 150);
    expect(omitted?.transcript).toContain('[Tool error omitted]');
  });
});

describe('compact on the edges', () => {
  const base = {
    messages: [user('u1', 'hello'), assistant('a1', [text('hi')])],
    trigger: 'manual' as const,
    system: 'SYSTEM',
    overhead: { system: 0, tools: 0 },
    signal: signal(),
    newId: () => 'ck',
    agent: 'build',
  };

  it('should size the summary by the smaller of the input limit and the window', async () => {
    const provider = fakeProvider();
    const out = await compact({
      ...base,
      model: { ...MODEL, limit: { context: 200_000, input: 150_000, output: 32_000 } },
      summarize: provider.summarize,
    });
    expect(out.status).toBe('completed');
    expect(provider.requests[0]?.maxTokens).toBeGreaterThan(0);
  });

  it('should give up when a rejected request cannot be made smaller than the fixed text alone', async () => {
    const out = await compact({
      ...base,
      system: 'S'.repeat(400_000),
      model: MODEL,
      summarize: () => Promise.reject(new ContextTooLongError('too long')),
    });
    expect(out).toMatchObject({
      status: 'failed',
      error: { type: 'compaction.failed', message: expect.stringContaining('cannot be reduced further') },
    });
  });
});

describe('createStrictSession with instruction files read by the session', () => {
  it('should read the instruction files through the file system it is given', async () => {
    const files: Record<string, string> = { '/g/AGENTS.md': 'Global rule.' };
    const fs: InstructionFs = {
      exists: path => Promise.resolve(path in files),
      read: path => Promise.resolve(files[path] ?? ''),
      findUp: () => Promise.resolve([]),
      glob: () => Promise.resolve([]),
      resolve: path => path,
    };
    const session = createStrictSession({
      model: MODEL,
      env: {
        directory: '/w',
        worktree: '/w',
        isGitRepo: false,
        platform: 'linux',
        now: new Date('2026-12-08T00:00:00Z'),
      },
      instructions: { fs, search: { directory: '/w', worktree: '/w', globalFiles: ['/g/AGENTS.md'] } },
      summarize: fakeProvider().summarize,
      toolsTokens: () => 0,
      newId: () => 'id',
      now: () => 1,
    });
    expect((await session.system()).join('\n')).toContain('Global rule.');
  });
});

const usage = (input: number): Usage => ({ input, output: 5, cacheRead: 0, cacheWrite: 0 });
const ask = (value: string): ModelMessage => ({ role: 'user', content: value });
const call = (id: string): ModelMessage => ({
  role: 'assistant',
  parts: [{ type: 'tool-call', id, name: 'read', input: { path: id } }],
});
const result = (id: string, value: string): ModelMessage => ({ role: 'tool', callId: id, text: value });
const TOTALS = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };

const deps = (over: { date?: string; reply?: () => Promise<{ text: string }>; skills?: ModeDeps['env']['skills'] }) => {
  const requests: ModelRequest[] = [];
  const value: ModeDeps = {
    env: {
      sessionId: 'sess',
      mode: 'strict',
      cwd: '/work',
      home: '/home/agent',
      model: 'claude-opus-5-5',
      platform: 'linux',
      date: over.date ?? '2026-12-08',
      skills: over.skills ?? [],
      readableRoots: [],
    },
    model: { apiId: 'claude-opus-5-5', providerId: 'anthropic', limit: { context: 200_000 } },
    summarize: async request => {
      requests.push(request);
      const reply = over.reply === undefined ? { text: FILLED } : await over.reply();
      return { text: reply.text, finish: 'end', usage: usage(10) };
    },
    readInstructions: async () => [],
    now: () => 1_000,
    shellEnv: {},
    secretVars: [],
  };
  return { value, requests };
};

describe('strictMode on the edges', () => {
  it('should list the skills, sorted, with their paths escaped', async () => {
    const { value } = deps({
      skills: [
        { name: 'zeta', description: 'last', path: '/s/z' },
        { name: 'alpha', description: 'first', path: '/s/a&b<c>' },
      ],
    });
    const system = await strictMode(value).system(value.env);
    expect(system).toContain('<available_skills>');
    expect(system).toContain('/s/a&amp;b&lt;c&gt;');
    expect(system.indexOf('alpha')).toBeLessThan(system.indexOf('zeta'));
  });

  it('should fall back to the clock when the date is not a date', async () => {
    const { value } = deps({ date: 'garbage' });
    expect(await strictMode(value).system(value.env)).toContain('1970');
  });

  it('should measure the context from the loop’s own count when there is no usage', async () => {
    const { value, requests } = deps({});
    const prepared = await strictMode(value).prepareCall({
      turn: 1,
      totals: TOTALS,
      messages: [ask('s'), call('a'), result('a', 'x'), ask('more')],
      step: 2,
      contextTokens: 175_000,
      maxSteps: 50,
      signal: signal(),
    });
    expect(prepared.compaction).toBeDefined();
    expect(requests).toHaveLength(1);
  });

  it('should answer a summary failure that is not a context-length error with no compaction', async () => {
    const { value } = deps({
      reply: () => Promise.reject(new Error('boom')),
    });
    const mode = strictMode(value);
    await mode.prepareCall({
      turn: 1,
      totals: TOTALS,
      messages: [ask('s'), call('a'), result('a', ofTokens(20_000))],
      step: 1,
      maxSteps: 50,
      signal: signal(),
    });
    expect(await mode.compactNow(signal())).toBeUndefined();
  });

  it('should read a history that does not continue what it handed out as a fresh one', async () => {
    const { value } = deps({});
    const mode = strictMode(value);
    const first = await mode.prepareCall({
      turn: 1,
      totals: TOTALS,
      messages: [ask('one')],
      step: 1,
      maxSteps: 50,
      signal: signal(),
    });
    expect(first.messages).toHaveLength(1);
    const second = await mode.prepareCall({
      turn: 1,
      totals: TOTALS,
      messages: [ask('two')],
      step: 1,
      maxSteps: 50,
      signal: signal(),
    });
    expect(second.messages).toEqual([ask('two')]);
  });
});
