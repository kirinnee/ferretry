import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerReader } from '../../../daemon/reader/index.ts';
import { commandKindOf } from '../../../daemon/reader/lib/command-kind.ts';
import { ClaudeTranscriptParser } from '../../../daemon/reader/lib/transcript/claude.ts';
import { messageFrom } from '../../../daemon/reader/lib/time-facts.ts';
import { peerEnvelopePreamble } from '@ferretry/core-mailbox/contract';

/**
 * What the reader says about time beyond tokens: what a shell command is for, which command was left running and how it
 * ended, and who wrote a message. Everything here is read off invented records shaped like Claude's and Codex's own.
 */

describe('what a shell command is for', () => {
  const table: readonly (readonly [string, string | undefined])[] = [
    ['bun test packages/a', 'test'],
    ['cd /work/app && nice -n 15 direnv exec . bun test --timeout 120000 x.test.ts', 'test'],
    ['FOO=bar env A=b timeout 60 vitest run', 'test'],
    ['bun run test:coverage', 'test'],
    ['cargo nextest run', 'test'],
    ['tsc -p tsconfig.json --noEmit', 'typecheck'],
    ['npm run typecheck', 'typecheck'],
    ['eslint . && prettier --check .', 'lint'],
    ['bun run build', 'build'],
    ['docker build -t x .', 'build'],
    ['bun install --frozen-lockfile', 'install'],
    ['git push origin HEAD', 'git'],
    ['cd x && git status', 'git'],
    ['sleep 90', 'sleep'],
    ['gh run watch 123 --exit-status', 'ci'],
    ['gh pr checks 42 --watch', 'ci'],
    ['until gh pr checks 42 | grep -q pass; do sleep 30; done', 'ci'],
    ['for i in 1 2 3; do gh run view 9; sleep 20; done', 'ci'],
    ['gh pr view 42', undefined],
    ['fy wait mxy7cmyl --yes', 'ferret'],
    ['fy5 wait abc', 'ferret'],
    ['fy send brent "hello"', undefined],
    ['rg -n foo src', 'search'],
    ['find . -name "*.ts" | grep x', 'search'],
    ['git grep -n foo', 'search'],
    ['git status && rg foo', 'git'],
    ['bun test | grep fail', 'test'],
    // the most waiting kind of a chain wins: ci > ferret > test > build > typecheck > lint > sleep > install > git > search
    ['bun test && git push && sleep 1', 'test'],
    ['sleep 600; git log', 'sleep'],
    ['until git ls-remote origin main | rg abc; do sleep 20; done', 'sleep'],
    ['sleep 5 && bun run build', 'build'],
    ['bun run build; bun run typecheck; git status', 'build'],
    ['git pull && bun install && sleep 5 && gh run watch 1', 'ci'],
    ['bash -lc "cd x && bun test"', 'test'],
    ["direnv exec . bash -c 'tsc --noEmit'", 'typecheck'],
    // quoted text, heredocs and substitutions are data, not commands
    ['echo "bun test passed"', undefined],
    ['git commit -m "fix: bun test and gh run watch"', 'git'],
    ["cat > notes.md <<'EOF'\nbun test\ngh run watch 1\nEOF", undefined],
    ['echo $(bun test)', undefined],
    ['ls -la && pwd', undefined],
    ['', undefined],
    // a command that only prints a file is `read`: the lowest rank, and only with a file to print
    ['cat src/a.ts', 'read'],
    ['head -n 20 a.ts', 'read'],
    ['tail -50 log.txt', 'read'],
    ['less README.md && cd x', 'read'],
    ['bat a.ts', 'read'],
    ['nl -ba a.ts', 'read'],
    ["sed -n '1,40p' a.ts", 'read'],
    ["cd x && sed -n -e '3p' a.ts", 'read'],
    ['cat a.ts 2>/dev/null', 'read'],
    ['cat', undefined],
    ['head -5', undefined],
    ['tail -n 5', undefined],
    ["sed -n '1,5p'", undefined],
    ["sed -i 's/a/b/' a.ts", undefined],
    ["sed -ni '2p' a.ts", undefined],
    ['sed s/a/b/ a.ts', undefined],
    ['cat a.ts > b.ts', undefined],
    ['cat a.ts >>b.ts', undefined],
    ['cat > a.ts <<EOF\nx\nEOF', undefined],
    ['cat <<EOF\nx\nEOF', undefined],
    ['bun test | tail -5', 'test'],
    ['cat a | grep b', 'search'],
    ['git log | head -5', 'git'],
    ['ls | head -5', undefined],
    ['cat a.ts; bun run build', 'build'],
  ];
  test.each(table)('%j is %j', (command, kind) => {
    expect(commandKindOf(command)).toBe(kind as never);
  });

  test('a very long line is read to a bound and still answers', () => {
    expect(commandKindOf(`${'echo x; '.repeat(10_000)}bun test`)).toBeUndefined();
    expect(commandKindOf(`bun test; ${'echo x; '.repeat(10_000)}`)).toBe('test');
  });
});

describe('who wrote a user message', () => {
  const banner = peerEnvelopePreamble({ name: 'brent', sessionId: 's1', kind: 'message', clientName: 'fy' });
  test('a person, a ferret by its banner, and the harness by its own record or notice', () => {
    expect(messageFrom({ text: 'please run the tests', harness: false })).toBe('person');
    expect(messageFrom({ text: `${banner}the build is green`, harness: false })).toBe('ferret');
    expect(messageFrom({ text: `${banner}the build is green`, harness: true })).toBe('harness');
    expect(messageFrom({ text: '[ferretry] your login moved', harness: false })).toBe('harness');
  });
});

const stamp = (n: number): string => new Date(Date.UTC(2026, 1, 1) + n * 1_000).toISOString();
const encode = (lines: readonly string[]): Uint8Array => new TextEncoder().encode(`${lines.join('\n')}\n`);

/** A transcript file as one harness's bytes, behind the reader's own door. */
const readerOver = (format: 'claude' | 'codex', lines: readonly string[]) => {
  const bytes = encode(lines);
  return registerReader({
    bytes: async () => ({
      format,
      file: 'file-1',
      size: bytes.byteLength,
      mtimeMs: 1,
      read: async (offset: number, length: number) => bytes.slice(offset, offset + length),
      stat: async () => ({ size: bytes.byteLength, mtimeMs: 1 }),
      close: async () => undefined,
    }),
    transcripts: async () => undefined,
    exists: async () => true,
    codec: {
      tag: async input => new Uint8Array(createHmac('sha256', 'k').update(input).digest()),
      matches: async () => true,
    },
    redactor: {
      redact: async text => text,
      batch: async work => work({ text: async value => value, data: async value => value }),
    },
    now: () => 0,
  }).contextEvents;
};

describe('through the real reader', () => {
  test('Claude: a command left running, its end report and a ferret’s message', async () => {
    const line = (n: number, type: string, message: object, extra: object = {}): string =>
      JSON.stringify({ type, uuid: `${type}-${String(n)}`, timestamp: stamp(n), sessionId: 's1', message, ...extra });
    const banner = peerEnvelopePreamble({ name: 'brent', sessionId: 's1', kind: 'message', clientName: 'fy' });
    const page = await readerOver('claude', [
      line(1, 'user', { role: 'user', content: 'run the build in the background' }),
      line(2, 'assistant', {
        id: 'm-1',
        role: 'assistant',
        model: 'claude-sonnet-5-5',
        content: [
          {
            type: 'tool_use',
            id: 't1',
            name: 'Bash',
            input: { command: 'cd x && bun run build', run_in_background: true },
          },
        ],
      }),
      line(3, 'user', {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 't1',
            content: 'Command running in background with ID: bx9f. Output is being written to: /tmp/o',
          },
        ],
      }),
      line(
        40,
        'user',
        {
          role: 'user',
          content:
            '<task-notification>\n<task-id>bx9f</task-id>\n<status>completed</status>\n<summary>Background command "build" completed (exit code 0)</summary>\n</task-notification>',
        },
        { origin: { kind: 'task-notification' } },
      ),
      line(50, 'user', { role: 'user', content: `${banner}done on my side` }),
    ]).page('lead', {});

    const call = page.events.find(event => event.kind === 'tool-call');
    expect(call).toMatchObject({ command: 'build' });
    const started = page.events.find(event => event.kind === 'tool-result');
    const finished = page.events.find(event => event.kind === 'message' && event.ended !== undefined);
    expect(started?.kind === 'tool-result' && started.background).toEqual(expect.any(String));
    // the same handle on both ends, and never the task id itself
    expect(finished).toMatchObject({ from: 'harness', ended: { failed: false } });
    expect(finished?.kind === 'message' && finished.ended?.task).toBe(
      started?.kind === 'tool-result' ? started.background : '',
    );
    expect(JSON.stringify(page)).not.toContain('bx9f');
    const messages = page.events.filter(event => event.kind === 'message' && event.role === 'user');
    expect(messages.map(event => (event.kind === 'message' ? event.from : undefined))).toEqual([
      'person',
      'harness',
      'ferret',
    ]);
  });

  test('Claude: an end report queued while Claude was busy reaches the timeline as a queued end, once, with no text', async () => {
    const line = (n: number, type: string, message: object, extra: object = {}): string =>
      JSON.stringify({ type, uuid: `${type}-${String(n)}`, timestamp: stamp(n), sessionId: 's1', message, ...extra });
    const lines = [
      line(1, 'user', { role: 'user', content: 'build it' }),
      line(2, 'assistant', {
        id: 'm-1',
        role: 'assistant',
        model: 'claude-sonnet-5-5',
        content: [
          { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'bun run build', run_in_background: true } },
        ],
      }),
      line(3, 'user', {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Command running in background with ID: bx9f.' }],
      }),
      JSON.stringify({
        type: 'attachment',
        uuid: 'a-1',
        timestamp: stamp(30),
        sessionId: 's1',
        attachment: {
          type: 'queued_command',
          commandMode: 'task-notification',
          prompt:
            '<task-notification>\n<task-id>bx9f</task-id>\n<status>failed</status>\n<summary>Background command "build" failed (exit code 2)</summary>\n</task-notification>',
        },
      }),
    ];
    const page = await readerOver('claude', lines).page('lead', {});
    const queued = page.events.filter(event => event.kind === 'message' && event.ended !== undefined);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ from: 'harness', ended: { failed: true, queued: true } });
    expect(JSON.stringify(page)).not.toContain('bx9f');
    // the chat's own parser never sees it
    const chat = new ClaudeTranscriptParser().parseRecord(JSON.parse(lines[3] as string));
    expect(chat.events).toEqual([]);
  });

  test('Codex: one command from its first call to the poll that ended it', async () => {
    const fixture = readFileSync(
      new URL('../../fixtures/transcript/codex-rollouts/codex-0.163.0.jsonl', import.meta.url),
      'utf8',
    )
      .split('\n')
      .filter(Boolean)
      .slice(0, 14);
    const item = (n: number, payload: object): string =>
      JSON.stringify({ timestamp: stamp(100 + n), ordinal: 100 + n, type: 'response_item', payload });
    const page = await readerOver('codex', [
      ...fixture,
      item(1, {
        type: 'custom_tool_call',
        status: 'completed',
        call_id: 'c1',
        name: 'exec',
        input:
          'const r = await tools.exec_command({"cmd":"cd /w && bun run build","workdir":"/w","yield_time_ms":10000});\ntext(r.output);\n',
      }),
      item(2, {
        type: 'custom_tool_call_output',
        call_id: 'c1',
        output: 'Script running with cell ID 133\nWall time 11.0 seconds\nOutput:\n',
      }),
      item(3, {
        type: 'function_call',
        call_id: 'c2',
        name: 'wait',
        arguments: '{"cell_id":"133","yield_time_ms":1000}',
      }),
      item(4, {
        type: 'function_call_output',
        call_id: 'c2',
        output: 'Script completed\nWall time 40.0 seconds\nOutput:\n',
      }),
    ]).page('lead', {});

    const calls = page.events.filter(event => event.kind === 'tool-call');
    const results = page.events.filter(event => event.kind === 'tool-result');
    expect(calls[0]).toMatchObject({ command: 'build' });
    expect(calls[1]?.kind === 'tool-call' && calls[1].polls).toEqual(expect.any(String));
    expect(results[0]?.kind === 'tool-result' && results[0].running).toBe(
      calls[1]?.kind === 'tool-call' ? calls[1].polls : '',
    );
    expect(results[1]).toMatchObject({ ended: { failed: false } });
  });
});
