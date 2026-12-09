import { describe, expect, it } from 'bun:test';
import { createStrictSession, strictTools, type StrictConfig } from '../../../agent/modes/strict/index.ts';
import { instructionPaths, instructionParts, type InstructionFs } from '../../../agent/modes/strict/instructions.ts';
import { FAMILY_TEXT } from '../../../agent/modes/strict/families.ts';
import { renderCheckpoint } from '../../../agent/modes/strict/compaction/summary.ts';
import { MAX_STEPS_PROMPT } from '../../../agent/modes/strict/steps.ts';
import { assistant, FILLED, fakeProvider, MODEL, ofTokens, signal, text, tokens, tool, user } from './support.ts';

const env = {
  directory: '/w',
  worktree: '/w',
  isGitRepo: false,
  platform: 'linux',
  now: new Date('2026-12-08T00:00:00Z'),
};

const config = (over: Partial<StrictConfig> = {}): StrictConfig => {
  let n = 0;
  return {
    model: MODEL,
    env,
    summarize: fakeProvider().summarize,
    toolsTokens: () => 0,
    newId: () => `id${++n}`,
    now: () => 42,
    ...over,
  };
};

describe('prepareCall', () => {
  it('should build the system array with the family prompt first', async () => {
    const session = createStrictSession(config());
    const system = await session.system();
    expect(system[0]).toBe(FAMILY_TEXT.anthropic);
    expect(system[1]).toContain('<env>');
  });

  it('should add reminders and the max-steps prompt, in that order, without compacting a small conversation', async () => {
    const provider = fakeProvider();
    const session = createStrictSession(config({ agent: 'plan', maxSteps: 3, summarize: provider.summarize }));
    const messages = [user('u1', 'plan it')];
    const out = await session.prepareCall({ messages, step: 3, signal: signal() });
    expect(provider.requests).toHaveLength(0);
    expect(out.compaction).toBeUndefined();
    expect(out.state).toBe(messages);
    expect(out.request[0]?.parts).toHaveLength(2);
    expect(out.request[0]?.parts[1]).toMatchObject({ synthetic: true });
    expect(out.request.at(-1)).toMatchObject({ role: 'assistant', parts: [{ text: MAX_STEPS_PROMPT }] });
    // the stored conversation never keeps a reminder or the max-steps prompt
    expect(out.state[0]?.parts).toHaveLength(1);
  });

  it('should not add the max-steps prompt before the last step', async () => {
    const session = createStrictSession(config({ maxSteps: 3 }));
    const out = await session.prepareCall({ messages: [user('u1', 'x')], step: 2, signal: signal() });
    expect(out.request).toHaveLength(1);
  });

  it('should compact first when due, then remind and cap the steps on the compacted conversation', async () => {
    const provider = fakeProvider();
    const session = createStrictSession(config({ agent: 'plan', maxSteps: 1, summarize: provider.summarize }));
    const messages = [
      user('u1', 'go'),
      assistant('a1', [text('ok'), tool('c1', 'read', ofTokens(10))], { tokens: tokens(171_000, 100) }),
      user('u2', 'more'),
    ];
    const out = await session.prepareCall({ messages, step: 1, signal: signal() });
    expect(provider.requests).toHaveLength(1);
    expect(out.compaction).toEqual({
      trigger: 'auto',
      tokensBefore: out.compaction?.tokensBefore ?? 0,
      tokensAfter: out.compaction?.tokensAfter ?? 0,
    });
    expect(out.compaction?.tokensBefore).toBeGreaterThanOrEqual(170_000);
    expect(out.state).toHaveLength(1);
    expect(out.state[0]?.parts[0]).toEqual({ type: 'text', text: renderCheckpoint(FILLED, '[User]: more') });
    // reminders go on the LAST user message — the checkpoint now — and the cap goes after it
    expect(out.request[0]?.parts).toHaveLength(2);
    expect(out.request).toHaveLength(2);
  });

  it('should carry on with the full conversation when compaction fails, and say why', async () => {
    const session = createStrictSession(config({ summarize: fakeProvider([new Error('boom')]).summarize }));
    const messages = [
      user('u1', 'go'),
      assistant('a1', [text('ok')], { tokens: tokens(175_000, 100) }),
      user('u2', 'more'),
    ];
    const out = await session.prepareCall({ messages, step: 1, signal: signal() });
    expect(out.state).toBe(messages);
    expect(out.compactionFailure).toEqual({ type: 'compaction.failed', message: 'boom' });
  });

  it('should honour the ferret’s compactAt and a switched-off auto compaction', async () => {
    const messages = [
      user('u1', 'go'),
      assistant('a1', [text('ok')], { tokens: tokens(130_000, 100) }),
      user('u2', 'm'),
    ];
    const lowered = createStrictSession(config({ compactAt: 120_000 }));
    expect((await lowered.prepareCall({ messages, step: 1, signal: signal() })).compaction).toBeDefined();
    const off = createStrictSession(config({ compactAt: 120_000, autoCompact: false }));
    expect((await off.prepareCall({ messages, step: 1, signal: signal() })).compaction).toBeUndefined();
  });

  it('should compact on request even when automatic compaction is off', async () => {
    const session = createStrictSession(config({ autoCompact: false }));
    const out = await session.compactNow([user('u1', 'go'), assistant('a1', [text('ok')])], signal());
    expect(out.status).toBe('completed');
  });
});

describe('afterTurn', () => {
  it('should clear old tool output through prune, stamped with the injected clock', () => {
    const session = createStrictSession(config());
    const turn = (n: number, size: number) => [
      user(`u${n}`, 'q'),
      assistant(`a${n}`, [tool(`c${n}`, 'read', ofTokens(size))]),
    ];
    const messages = [...turn(1, 30_000), ...turn(2, 30_000), ...turn(3, 30_000), ...turn(4, 1), ...turn(5, 1)];
    const out = session.afterTurn(messages);
    expect(out.freed).toBe(60_000);
    expect(JSON.stringify(out.messages)).toContain('"compactedAt":42');
  });
});

describe('instruction files', () => {
  const fake = (files: Record<string, string>): InstructionFs => ({
    exists: p => Promise.resolve(p in files),
    read: p => Promise.resolve(files[p] ?? ''),
    findUp: (name, start, stop) => {
      const found: string[] = [];
      let dir = start;
      for (;;) {
        const candidate = `${dir === '/' ? '' : dir}/${name}`;
        if (candidate in files) found.push(candidate);
        if (dir === stop || dir === '/') break;
        dir = dir.slice(0, dir.lastIndexOf('/')) || '/';
      }
      return Promise.resolve(found);
    },
    glob: () => Promise.resolve([]),
    resolve: p => p,
  });
  const search = { directory: '/w/app', worktree: '/w', globalFiles: ['/g/AGENTS.md', '/h/CLAUDE.md'] };

  it('should use the first global file, and the first project file NAME that matches, from every ancestor', async () => {
    const fs = fake({
      '/g/AGENTS.md': 'G',
      '/h/CLAUDE.md': 'H',
      '/w/app/AGENTS.md': 'A1',
      '/w/AGENTS.md': 'A2',
      '/w/CLAUDE.md': 'C',
    });
    expect(await instructionPaths(fs, search)).toEqual(['/g/AGENTS.md', '/w/app/AGENTS.md', '/w/AGENTS.md']);
    expect(await instructionParts(fs, search)).toEqual([
      'Instructions from: /g/AGENTS.md\nG',
      'Instructions from: /w/app/AGENTS.md\nA1',
      'Instructions from: /w/AGENTS.md\nA2',
    ]);
  });

  it('should fall back through CLAUDE.md and CONTEXT.md, and skip empty files and URLs', async () => {
    expect(
      await instructionPaths(fake({ '/w/CLAUDE.md': 'C', '/w/CONTEXT.md': 'X' }), { ...search, globalFiles: [] }),
    ).toEqual(['/w/CLAUDE.md']);
    expect(await instructionPaths(fake({ '/w/CONTEXT.md': 'X' }), { ...search, globalFiles: [] })).toEqual([
      '/w/CONTEXT.md',
    ]);
    expect(await instructionParts(fake({ '/w/AGENTS.md': '' }), { ...search, globalFiles: [] })).toEqual([]);
    expect(
      await instructionPaths(fake({}), { ...search, globalFiles: [], extra: ['https://example.com/x.md'] }),
    ).toEqual([]);
  });
});

describe('strictTools', () => {
  const spec = (name: string) => ({ name, description: name, input: {}, kind: 'other' as const });
  const host = {
    list: () => ['read', 'bash', 'task', 'question', 'srv__tool'].map(spec),
    call: (name: string) => Promise.resolve({ ok: true as const, text: `ran ${name}` }),
  };

  it('should hide what upstream has but Ferretry leaves to its own machinery, and keep MCP tools', async () => {
    const wrapped = strictTools(host);
    expect(wrapped.list().map(t => t.name)).toEqual(['read', 'bash', 'srv__tool']);
    expect(await wrapped.call('read', {}, signal())).toEqual({ ok: true, text: 'ran read' });
    expect(await wrapped.call('task', {}, signal())).toEqual({ ok: false, text: 'Unknown tool: task' });
  });
});
