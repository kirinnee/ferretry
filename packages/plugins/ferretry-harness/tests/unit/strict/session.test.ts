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
    // the plan reminder, then the max-steps reminder, join the trailing user message: never an assistant (prefill) message
    expect(out.request).toHaveLength(1);
    expect(out.request[0]?.parts).toHaveLength(3);
    expect(out.request[0]?.parts[1]).toMatchObject({ synthetic: true });
    expect(out.request.at(-1)).toMatchObject({ role: 'user' });
    expect(out.request[0]?.parts[2]).toMatchObject({
      text: `<system-reminder>\n${MAX_STEPS_PROMPT}\n</system-reminder>`,
      synthetic: true,
    });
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
    expect(out.state[0]?.parts[0]).toEqual({ type: 'text', text: renderCheckpoint(FILLED, '[User]: more', 'more') });
    // reminders go on the LAST user message — the checkpoint now — and the cap joins it, as the request ends on a user message
    expect(out.request[0]?.parts).toHaveLength(3);
    expect(out.request).toHaveLength(1);
  });

  it('should keep the current user brief verbatim through a mid-turn compaction of a long agentic turn', async () => {
    const provider = fakeProvider();
    const session = createStrictSession(config({ summarize: provider.summarize }));
    const brief = `Build the importer. ${'Requirement: keep every column. '.repeat(40)}END-OF-BRIEF`;
    const steps = Array.from({ length: 80 }, (_, i) =>
      assistant(`a${i}`, [text(`step ${i}`), tool(`c${i}`, 'read', ofTokens(400))]),
    );
    const last = steps.pop();
    const messages = [
      user('u0', 'earlier ask'),
      assistant('a-old', [text('done')]),
      user('u1', brief),
      ...steps,
      ...(last === undefined ? [] : [{ ...last, tokens: tokens(175_000, 100) }]),
    ];
    const out = await session.prepareCall({ messages, step: 81, signal: signal() });
    expect(out.compaction).toBeDefined();
    const checkpoint = out.state[0]?.checkpoint;
    const recent = checkpoint?.recent ?? '';
    // the kept tail is all tool steps, yet the brief survives whole, beside them, as a structured field
    expect(checkpoint?.pinned).toBe(brief);
    expect(recent).not.toContain('earlier ask');
    expect(recent).not.toContain('<current-request>');
    expect(recent).toContain('[Assistant tool call]: read');
    expect(JSON.stringify(out.request)).toContain('END-OF-BRIEF');
    // and it is shown AFTER the historical frame, under the line that says it is still in progress
    const part = out.state[0]?.parts[0];
    const shown = part?.type === 'text' ? part.text : '';
    expect(shown.indexOf('</conversation-checkpoint>')).toBeLessThan(shown.indexOf(brief));
    expect(
      shown.endsWith(
        `\n\nThe user's current request, still in progress. Continue it:\n<current-request>\n${brief}\n</current-request length="${brief.length}">`,
      ),
    ).toBe(true);
  });

  it('should carry a pinned brief through a second compaction with no new user message', async () => {
    const session = createStrictSession(config({ summarize: fakeProvider().summarize }));
    const brief = 'Please port the module. KEEP-ME';
    const first = await session.compactNow(
      [
        user('u1', brief),
        ...Array.from({ length: 30 }, (_, i) =>
          assistant(`a${i}`, [text(`s${i}`), tool(`c${i}`, 'read', ofTokens(1_000))]),
        ),
      ],
      signal(),
    );
    if (first.status !== 'completed') throw new Error('expected completed');
    expect(first.messages[0]?.checkpoint?.pinned).toBe(brief);
    const second = await session.compactNow(
      [
        ...first.messages,
        ...Array.from({ length: 30 }, (_, i) =>
          assistant(`b${i}`, [text(`t${i}`), tool(`d${i}`, 'read', ofTokens(1_000))]),
        ),
      ],
      signal(),
    );
    if (second.status !== 'completed') throw new Error('expected completed');
    expect(second.messages[0]?.checkpoint?.pinned).toBe(brief);
  });

  it('should not compact again at the next step when the brief alone is bigger than the ceiling', async () => {
    const provider = fakeProvider();
    const session = createStrictSession(config({ summarize: provider.summarize }));
    const brief = `HEAD${ofTokens(172_000)}TAIL`;
    const steps = Array.from({ length: 30 }, (_, i) =>
      assistant(`a${i}`, [text(`s${i}`), tool(`c${i}`, 'read', ofTokens(1_000))]),
    );
    const last = steps.pop();
    const messages = [
      user('u1', brief),
      ...steps,
      ...(last === undefined ? [] : [{ ...last, tokens: tokens(175_000, 100) }]),
    ];
    const first = await session.prepareCall({ messages, step: 30, signal: signal() });
    expect(first.compaction).toBeDefined();
    // the pinned brief is held to 15 000 tokens (60 000 characters), head and tail
    const pinned = first.state[0]?.checkpoint?.pinned ?? '';
    expect(pinned.startsWith('HEAD')).toBe(true);
    expect(pinned.endsWith('TAIL')).toBe(true);
    expect(pinned).toContain('characters omitted …]');
    expect(pinned.length).toBeLessThan(61_000);
    expect(first.compaction?.tokensAfter).toBeLessThan(170_000);
    const calls = provider.requests.length;
    const next = [...first.state, assistant('n1', [text('go on'), tool('n1', 'read', ofTokens(200))])];
    const second = await session.prepareCall({ messages: next, step: 31, signal: signal() });
    expect(second.compaction).toBeUndefined();
    expect(provider.requests).toHaveLength(calls);
  });

  it('should back off from automatic compaction for the rest of a turn after one fails, and try again next turn', async () => {
    const provider = fakeProvider([new Error('boom')]);
    const session = createStrictSession(config({ summarize: provider.summarize }));
    const messages = [
      user('u1', 'go'),
      assistant('a1', [text('ok')], { tokens: tokens(175_000, 100) }),
      user('u2', 'more'),
    ];
    expect((await session.prepareCall({ messages, step: 1, signal: signal() })).compactionFailure).toBeDefined();
    expect(provider.requests).toHaveLength(1);
    const again = await session.prepareCall({ messages, step: 2, signal: signal() });
    await session.prepareCall({ messages, step: 3, signal: signal() });
    expect(provider.requests).toHaveLength(1);
    expect(again.compactionFailure).toBeUndefined();
    await session.prepareCall({ messages, step: 1, signal: signal() });
    expect(provider.requests.length).toBeGreaterThan(1);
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

  it('should add configured extra files: absolute by glob, `~/` from home, relative by search upward', async () => {
    const globbed: [string, string][] = [];
    const fs: InstructionFs = {
      ...fake({ '/w/app/rules.md': 'R' }),
      glob: (pattern, directory) => {
        globbed.push([pattern, directory]);
        return Promise.resolve([`${directory === '/' ? '' : directory}/${pattern}`]);
      },
    };
    const paths = await instructionPaths(fs, {
      ...search,
      globalFiles: [],
      home: '/home/me',
      extra: ['/abs/dir/*.md', '/root.md', '~/notes/more.md', 'rules.md'],
    });
    expect(globbed).toEqual([
      ['*.md', '/abs/dir'],
      ['root.md', '/'],
      ['more.md', '/home/me/notes'],
    ]);
    expect(paths).toEqual(['/abs/dir/*.md', '/root.md', '/home/me/notes/more.md', '/w/app/rules.md']);
  });

  it('should leave `~/` as a relative name when no home is known', async () => {
    const found: string[] = [];
    const fs: InstructionFs = {
      ...fake({}),
      findUp: name => {
        found.push(name);
        return Promise.resolve([]);
      },
    };
    await instructionPaths(fs, { ...search, globalFiles: [], extra: ['~/x.md'] });
    expect(found).toContain('~/x.md');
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
