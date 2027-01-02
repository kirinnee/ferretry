import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerReader } from '../../../daemon/reader/index.ts';
import { commandKindOf } from '../../../daemon/reader/lib/command-kind.ts';
import { ClaudeTranscriptParser } from '../../../daemon/reader/lib/transcript/claude.ts';
import {
  messageFrom,
  polledHandles,
  scriptOutcome,
  shellCommandOf,
  startsNoCommand,
} from '../../../daemon/reader/lib/time-facts.ts';
import { automaticMessage, peerEnvelopePreamble } from '@ferretry/core-mailbox/contract';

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
    // a first word that every object has (constructor, toString, valueOf) is no program of ours and must not throw
    ['cat <<\\EOF\nconstructor of things\nEOF', undefined],
    ['toString x', undefined],
    ['valueOf a.ts', undefined],
    ['__proto__ a.ts', undefined],
  ];
  test.each(table)('%j is %j', (command, kind) => {
    expect(commandKindOf(command)).toBe(kind as never);
  });

  test('a very long line is read to a bound and still answers', () => {
    expect(commandKindOf(`${'echo x; '.repeat(10_000)}bun test`)).toBeUndefined();
    expect(commandKindOf(`bun test; ${'echo x; '.repeat(10_000)}`)).toBe('test');
  });
});

describe('the command of a Codex script that is no plain JSON string', () => {
  const run = (cmdPart: string, before = ''): string | undefined =>
    shellCommandOf('exec', `${before}await tools.exec_command({ ${cmdPart}, workdir: "/w" });`);

  test('a template without ${}, a single-quoted string and String.raw are read as the text they hold', () => {
    expect(run('cmd: `bun test a.test.ts`')).toBe('bun test a.test.ts');
    expect(run("cmd: 'bun run build'")).toBe('bun run build');
    expect(run('cmd: String.raw`bun run typecheck`')).toBe('bun run typecheck');
  });

  test('a template with ${}: one plain word stands where each ${...} stood, and nothing is evaluated', () => {
    // at the end, in the middle, at the start
    expect(commandKindOf(run('cmd: `bun test ${file} --bail`') as string)).toBe('test');
    expect(commandKindOf(run('cmd: `cd ${dir} && bun test`') as string)).toBe('test');
    expect(commandKindOf(run('cmd: `${prefix} && bun run build`') as string)).toBe('build');
    // nested braces, strings with a brace in them, and a template inside the expression are counted to the matching brace
    expect(commandKindOf(run('cmd: `cd ${a ? `x${b}` : "}"} && bun test ${{ k: { v: 1 } }.k.v}`') as string)).toBe(
      'test',
    );
    // the text around is what the kind reads: the placeholder is no program and no subcommand
    expect(commandKindOf(run('cmd: `${tool} test`') as string)).toBeUndefined();
    expect(commandKindOf(run('cmd: `${tool}`') as string)).toBeUndefined();
    expect(commandKindOf(run('cmd: `git ${args}`') as string)).toBe('git');
    // not matched: no kind at all, never a guess from half of it
    expect(run('cmd: `bun test ${file`')).toBeUndefined();
    // the rest of the text matters: a command after the expression, and a quote around it, are read to the end
    expect(commandKindOf(run('cmd: `git -C ${d} diff && bun test`') as string)).toBe('test');
    expect(commandKindOf(run('cmd: `sleep ${n}; gh pr checks 1`') as string)).toBe('ci');
  });

  test('a name is read only when it is a const with a literal in the same script', () => {
    expect(run('cmd: command', 'const command = `bun run build`;\n')).toBe('bun run build');
    expect(run('cmd', "const cmd = 'cargo test';\n")).toBe('cargo test');
    expect(run('cmd', 'const cmd = `git status ${flag}`;\n')).toBe('git status _ph_');
    // anything else stays without a kind: a computed value, a parameter, no declaration at all
    expect(run('cmd', 'const cmd = pick();\n')).toBeUndefined();
    expect(run('cmd')).toBeUndefined();
    expect(run('cmd: other', 'for (const other of list) {}\n')).toBeUndefined();
  });

  test('a quote inside a template does not swallow the next command', () => {
    const script =
      'await tools.exec_command({ cmd: `git commit -m "${m}"` }); await tools.exec_command({ cmd: "bun test" });';
    expect(
      shellCommandOf('exec', script)
        ?.split('\n')
        .map(line => commandKindOf(line)),
    ).toEqual(['git', 'test']);
  });

  test('escapes: \\n \\t \\r and a line continuation have their real value; String.raw keeps the backslash', () => {
    expect(run('cmd: `git status\\nbun test`')).toBe('git status\nbun test');
    expect(commandKindOf(run('cmd: `git status\\nbun test`') as string)).toBe('test');
    expect(run("cmd: 'a\\tb'")).toBe('a\tb');
    // a heredoc's end line is found, so the command after it is read (not swallowed)
    expect(commandKindOf(run("cmd: `cat > f <<'EOF'\\nnote\\nEOF\\nbun test`") as string)).toBe('test');
    expect(run('cmd: `a\\\nb`')).toBe('ab');
    expect(commandKindOf(run('cmd: String.raw`rg a\\;make x`') as string)).toBe('search');
  });

  test('a name: only a const, declared once, never a parameter or a loop name', () => {
    const block = (name: string, text: string): string =>
      `const ${name} = ${text}; await tools.exec_command({ cmd: ${name} });\n`;
    // two blocks with their own const: neither is read as the first
    expect(shellCommandOf('exec', block('cmd', "'git status'") + block('cmd', "'bun test'"))).toBeUndefined();
    expect(
      shellCommandOf('exec', 'let cmd = "ls"; cmd = "bun test"; await tools.exec_command({ cmd });'),
    ).toBeUndefined();
    expect(
      shellCommandOf('exec', 'const run = (cmd) => tools.exec_command({ cmd }); const cmd = "ls"; await run(cmd);'),
    ).toBeUndefined();
    expect(shellCommandOf('exec', 'for (const cmd of list) await tools.exec_command({ cmd });')).toBeUndefined();
    expect(shellCommandOf('exec', block('cmd', "'bun test'"))).toBe('bun test');
  });

  test('a literal that goes on is not read: only , } ; ) or the end of the line may follow', () => {
    expect(run('cmd: "git add . && " + rest')).toBeUndefined();
    expect(run('cmd: "git add . && " + "bun test"')).toBeUndefined();
    expect(
      shellCommandOf('exec', 'const cmd = "git status && " + rest; await tools.exec_command({ cmd });'),
    ).toBeUndefined();
    expect(run('cmd: "bun test"')).toBe('bun test');
  });

  test('a call or a literal that is never closed has no kind', () => {
    expect(shellCommandOf('exec', 'await tools.exec_command({ cmd: "bun test"')).toBeUndefined();
    expect(shellCommandOf('exec', 'const cmd = "bun test\nawait tools.exec_command({ cmd });')).toBeUndefined();
  });

  test('the arguments of a call end at its closing bracket, not at the next call', () => {
    expect(shellCommandOf('exec', "tools.exec_command(opts); const o = { cmd: 'bun test' };")).toBeUndefined();
    expect(shellCommandOf('exec', 'tools.exec_command({ workdir: "/w", cmd: "bun test" });')).toBe('bun test');
  });

  test('the arguments of one call are never read from another call', () => {
    const script = 'await tools.exec_command({ cmd }); await tools.exec_command({ cmd: "bun test x" });';
    expect(shellCommandOf('exec', script)).toBe('bun test x');
  });

  test('a script of several commands keeps its one line per command, the unreadable ones left out', () => {
    const script =
      'await tools.exec_command({ cmd: "git status" }); await tools.exec_command({ cmd: `bun test ${f}` }); await tools.exec_command({ cmd: pick() });';
    expect(shellCommandOf('exec', script)).toBe('git status\nbun test _ph_');
  });

  test('only the first characters of a script are read: a command named after them, or a literal that runs past them, has no kind', () => {
    const filler = `/* ${'x'.repeat(25_000)} */\n`;
    expect(shellCommandOf('exec', `${filler}await tools.exec_command({ cmd: \`bun test \${f}\` });`)).toBeUndefined();
    expect(shellCommandOf('exec', `await tools.exec_command({ cmd: \`${'a'.repeat(25_000)}\` });`)).toBeUndefined();
  });

  test('through the real reader: a test written as a template with ${} has the kind test', async () => {
    const fixture = readFileSync(
      new URL('../../fixtures/transcript/codex-rollouts/codex-0.163.0.jsonl', import.meta.url),
      'utf8',
    )
      .split('\n')
      .filter(Boolean)
      .slice(0, 14);
    const line = JSON.stringify({
      timestamp: stamp(320),
      ordinal: 320,
      type: 'response_item',
      payload: {
        type: 'custom_tool_call',
        status: 'completed',
        call_id: 'k1',
        name: 'exec',
        input: 'const file = "a.test.ts";\nawait tools.exec_command({ cmd: `bun test ${file}`, workdir: "/w" });',
      },
    });
    const page = await readerOver('codex', [...fixture, line]).page('lead', {});
    expect(page.events.filter(event => event.kind === 'tool-call').at(-1)).toMatchObject({ command: 'test' });
    // the raw text never leaves
    expect(JSON.stringify(page)).not.toContain('a.test.ts');
  });
});

describe('who wrote a user message', () => {
  const banner = peerEnvelopePreamble({ name: 'brent', sessionId: 's1', kind: 'message', clientName: 'fy' });
  test('a person, a ferret by its banner, and the harness by its own record or notice', () => {
    expect(messageFrom({ text: 'please run the tests', harness: false })).toBe('person');
    expect(messageFrom({ text: `${banner}the build is green`, harness: false })).toBe('ferret');
    expect(messageFrom({ text: `${banner}the build is green`, harness: true })).toBe('harness');
    expect(messageFrom({ text: '[ferretry] your login moved', harness: false })).toBe('harness');
    expect(messageFrom({ text: automaticMessage({ kind: 'computer' }, 'the build is green'), harness: false })).toBe(
      'harness',
    );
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

describe('the command of a shell call, whatever shape its input has', () => {
  test('is nothing for an input that is no object, no string and no argv, and for a script literal that is no JSON', () => {
    expect(shellCommandOf('Bash', null)).toBeUndefined();
    expect(shellCommandOf('Bash', [1, 2])).toBeUndefined();
    expect(shellCommandOf('Bash', { command: 5 })).toBeUndefined();
    expect(shellCommandOf('Bash', { command: ['bun', 'test'] })).toBe('bun test');
    expect(shellCommandOf('exec', 'await tools.exec_command({"cmd": "echo \\x41"});')).toBeUndefined();
  });
});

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

/**
 * A Codex script's result, as the harness writes it: a header part ("Script completed / Wall time N seconds / Output:") and one part
 * per `text()` the script called. The shapes are the real ones (read off real rollouts, shape only); the values are invented.
 */
describe('what a Codex script’s result says about its commands', () => {
  const header = 'Script completed\nWall time 10.1 seconds\nOutput:\n';
  const record = (extra: object) =>
    JSON.stringify({ chunk_id: 'ab12cd', wall_time_seconds: 10, output: '…', ...extra });
  const parts = (...texts: string[]) => [header, ...texts].map(text => ({ type: 'input_text', text }));
  const outcomeOf = (...texts: string[]) => scriptOutcome(parts(...texts), [header, ...texts].join('\n'));

  test('a session id with no exit code is a command still running, whatever the header says', () => {
    expect(outcomeOf(record({ session_id: 48213 }))).toEqual({
      running: ['session:48213'],
      exitFailed: false,
      cut: false,
    });
  });

  test('an exit code ends the command, and a non-zero one is a failure', () => {
    expect(outcomeOf(record({ exit_code: 0 }))).toEqual({
      running: [],
      exitFailed: false,
      cut: false,
      ended: { failed: false },
    });
    expect(outcomeOf(record({ exit_code: 1 }))).toEqual({
      running: [],
      exitFailed: true,
      cut: false,
      ended: { failed: true },
    });
  });

  test('several commands in one script: it is over only when none still runs; a failure is kept', () => {
    expect(outcomeOf(record({ session_id: 7 }), record({ exit_code: 2 }))).toEqual({
      running: ['session:7'],
      exitFailed: true,
      cut: false,
    });
    expect(outcomeOf(record({ session_id: 7 }), record({ session_id: 8 }), record({ session_id: 7 }))).toEqual({
      running: ['session:7', 'session:8'],
      exitFailed: false,
      cut: false,
    });
    expect(outcomeOf(record({ exit_code: 0 }), record({ exit_code: 3 }))).toMatchObject({ ended: { failed: true } });
  });

  test('a settled promise ({status, value}) and an array of records are read the same way', () => {
    const settled = (value: object) => JSON.stringify({ status: 'fulfilled', value: JSON.parse(record(value)) });
    expect(outcomeOf(settled({ session_id: 5 }))).toMatchObject({ running: ['session:5'] });
    expect(outcomeOf(`[${settled({ exit_code: 1 })},${settled({ session_id: 6 })}]`)).toEqual({
      running: ['session:6'],
      exitFailed: true,
      cut: false,
    });
  });

  test('only the record’s own fields count, never words in what a command printed', () => {
    const printed = JSON.stringify({
      chunk_id: 'a',
      exit_code: 0,
      output: '{"chunk_id":"b","session_id":9} exit_code 1',
    });
    expect(outcomeOf(printed)).toEqual({ running: [], exitFailed: false, cut: false, ended: { failed: false } });
    // an object without the harness's mark is the script's own value, and a plain-text part says nothing
    expect(outcomeOf('{"session_id":5,"exit_code":1}')).toBeUndefined();
    expect(outcomeOf('exit_code 1 and session_id 5, as the command printed it')).toBeUndefined();
    expect(outcomeOf(record({ session_id: '42' }))).toMatchObject({ running: ['session:42'] });
    expect(outcomeOf(record({ session_id: 'x42' }))).toMatchObject({ running: [] });
  });

  test('output that is cut short is never an end: only what is known to run is said', () => {
    const cut = record({ session_id: 5 }).slice(0, 40);
    expect(outcomeOf(cut)).toEqual({ running: [], exitFailed: false, cut: true });
    expect(outcomeOf(cut, record({ session_id: 6 }))).toEqual({ running: ['session:6'], exitFailed: false, cut: true });
    expect(outcomeOf(cut, record({ exit_code: 0 }))).toEqual({ running: [], exitFailed: false, cut: true });
  });

  test('a part that starts like JSON but is plain text (no mark of the harness in it) is no cut result', () => {
    expect(outcomeOf('[1, 2, 3] is the answer, not JSON')).toBeUndefined();
    expect(outcomeOf('{ not json at all')).toBeUndefined();
    // the same words WITH a mark: a record that was cut
    expect(outcomeOf(record({ session_id: 5 }).slice(0, 60))).toEqual({ running: [], exitFailed: false, cut: true });
  });

  test('a named map of records is read one level in: {"a": record, "b": record}', () => {
    const map = JSON.stringify({ a: JSON.parse(record({ session_id: 8 })), b: JSON.parse(record({ exit_code: 1 })) });
    expect(outcomeOf(map)).toEqual({ running: ['session:8'], exitFailed: true, cut: false });
    // only one level: a map of maps, or records that the command printed inside a string, are not read
    expect(outcomeOf(JSON.stringify({ a: { b: JSON.parse(record({ session_id: 8 })) } }))).toBeUndefined();
    expect(outcomeOf(JSON.stringify({ a: { output: record({ session_id: 8 }) } }))).toBeUndefined();
  });

  test('a script that polls several sessions names them all, in order, apart from the first', () => {
    const body =
      'const a = await tools.write_stdin({"session_id": 4}); const b = await tools.write_stdin({session_id: 9, chars: ""}); await tools.wait({cell_id: "7"});';
    expect(polledHandles('exec', body)).toEqual(['session:4', 'session:9', 'cell:7']);
    expect(polledHandles('wait', { cell_id: 3 })).toEqual(['cell:3']);
    expect(polledHandles('exec', 'tools.exec_command({cmd: "ls"})')).toEqual([]);
    expect(
      polledHandles(
        'exec',
        Array.from({ length: 40 }, (_, at) => `tools.write_stdin({session_id: ${String(at)}});`).join('\n'),
      ),
    ).toHaveLength(16);
  });

  test('a script that starts no command and polls none is said to run no command', () => {
    expect(startsNoCommand('exec', 'await tools.apply_patch({ patch: "…" });')).toBe(true);
    expect(startsNoCommand('exec', 'tools.exec_command({"cmd":"ls"});')).toBe(false);
    expect(startsNoCommand('exec', 'tools.write_stdin({session_id: 4});')).toBe(false);
    // a command whose text is no JSON string is still a command: a template literal, an object with a workdir, a variable
    expect(startsNoCommand('exec', 'await tools.exec_command({ cmd: `bun test ${file}` });')).toBe(false);
    expect(startsNoCommand('exec', 'await tools.exec_command({ cmd: "ls", workdir: "/x" });')).toBe(false);
    expect(startsNoCommand('exec', 'const c = pick(); await tools.exec_command({ cmd: c });')).toBe(false);
    // a name after character 20,000 still counts: the whole input is read
    expect(startsNoCommand('exec', `${'// filler\n'.repeat(3_000)}await tools.exec_command({ cmd: x });`)).toBe(false);
    expect(startsNoCommand('exec', `${'// filler\n'.repeat(3_000)}await tools.apply_patch({});`)).toBe(true);
    // an object input is no script, and a tool that is not a shell tool is never one
    expect(startsNoCommand('exec_command', { cmd: 'ls' })).toBe(false);
    expect(startsNoCommand('apply_patch', 'x')).toBe(false);
  });

  test('the reader says it on the call event', async () => {
    const fixture = readFileSync(
      new URL('../../fixtures/transcript/codex-rollouts/codex-0.163.0.jsonl', import.meta.url),
      'utf8',
    )
      .split('\n')
      .filter(Boolean)
      .slice(0, 14);
    const line = JSON.stringify({
      timestamp: stamp(310),
      ordinal: 310,
      type: 'response_item',
      payload: {
        type: 'custom_tool_call',
        status: 'completed',
        call_id: 'n1',
        name: 'exec',
        input: 'await tools.apply_patch({ patch: "…" });',
      },
    });
    const page = await readerOver('codex', [...fixture, line]).page('lead', {});
    expect(page.events.filter(event => event.kind === 'tool-call').at(-1)).toMatchObject({ noCommand: true });
  });

  test('a script that polls AND starts a command it cannot read still starts: polls and starts, no command', async () => {
    const fixture = readFileSync(
      new URL('../../fixtures/transcript/codex-rollouts/codex-0.163.0.jsonl', import.meta.url),
      'utf8',
    )
      .split('\n')
      .filter(Boolean)
      .slice(0, 14);
    const line = JSON.stringify({
      timestamp: stamp(330),
      ordinal: 330,
      type: 'response_item',
      payload: {
        type: 'custom_tool_call',
        status: 'completed',
        call_id: 's1',
        name: 'exec',
        input: 'await tools.write_stdin({session_id: 4}); await tools.exec_command({cmd: "git add " + f});',
      },
    });
    const page = await readerOver('codex', [...fixture, line]).page('lead', {});
    const call = page.events.filter(event => event.kind === 'tool-call').at(-1);
    expect(call).toMatchObject({ starts: true, polls: expect.any(String) });
    expect(call?.kind === 'tool-call' && call.command).toBeUndefined();
  });

  test('a made-up script of 19,000 characters with many calls of one name looks the name up once', () => {
    const call = 'await tools.exec_command({ cmd });\n';
    const script = `const cmd = "bun test";\n${call.repeat(Math.floor(19_000 / call.length))}`;
    const lines = shellCommandOf('exec', script)?.split('\n') ?? [];
    expect(lines.length).toBeGreaterThan(400);
    expect(new Set(lines)).toEqual(new Set(['bun test']));
  });

  test('the reader says every polled session of a call: polls is the first, alsoPolls the rest', async () => {
    const fixture = readFileSync(
      new URL('../../fixtures/transcript/codex-rollouts/codex-0.163.0.jsonl', import.meta.url),
      'utf8',
    )
      .split('\n')
      .filter(Boolean)
      .slice(0, 14);
    const line = JSON.stringify({
      timestamp: stamp(300),
      ordinal: 300,
      type: 'response_item',
      payload: {
        type: 'custom_tool_call',
        status: 'completed',
        call_id: 'p1',
        name: 'exec',
        input: 'tools.write_stdin({session_id: 4}); tools.write_stdin({session_id: 9});',
      },
    });
    const page = await readerOver('codex', [...fixture, line]).page('lead', {});
    const call = page.events.filter(event => event.kind === 'tool-call').at(-1);
    expect(call).toMatchObject({ polls: expect.any(String), alsoPolls: [expect.any(String)] });
    expect(call?.kind === 'tool-call' && call.alsoPolls?.[0]).not.toBe(call?.kind === 'tool-call' && call.polls);
  });

  test('a part that is no JSON but holds the harness’s own marks is a record read wrongly: the end is not recorded, nothing is read from it', () => {
    // a script that prints a label before the record: the part is no JSON, yet "chunk_id" and "session_id" stand in it
    const labelled = `status: ${record({ session_id: 5 })}`;
    expect(outcomeOf(labelled)).toEqual({ running: [], exitFailed: false, cut: true });
    expect(outcomeOf(`done ${record({ exit_code: 1 })}`)).toEqual({ running: [], exitFailed: false, cut: true });
    expect(outcomeOf('wall_time_seconds": 3 and nothing else')).toBeUndefined();
    expect(outcomeOf('"wall_time_seconds": 3 and nothing else')).toEqual({ running: [], exitFailed: false, cut: true });
    // what is whole in another part is still read, and the end is still not claimed
    expect(outcomeOf(labelled, record({ session_id: 6 }))).toEqual({
      running: ['session:6'],
      exitFailed: false,
      cut: true,
    });
  });

  test('a result with no output parts, a plain header and a failed script are not read from JSON', () => {
    expect(scriptOutcome('not parts', 'Script completed\nWall time 1 seconds')).toBeUndefined();
    expect(scriptOutcome(undefined, undefined)).toBeUndefined();
    expect(scriptOutcome(undefined, 'Script failed\nWall time 1 seconds\nOutput:\n')).toBeUndefined();
    // the whole text of a string result is read as one part
    expect(scriptOutcome(undefined, `${header}${record({ exit_code: 1 })}`)).toMatchObject({ ended: { failed: true } });
  });

  test('through the real reader: running sessions, a failed exit and a polling script that starts a command', async () => {
    const item = (n: number, payload: object): string =>
      JSON.stringify({ timestamp: stamp(200 + n), ordinal: 200 + n, type: 'response_item', payload });
    const fixture = readFileSync(
      new URL('../../fixtures/transcript/codex-rollouts/codex-0.163.0.jsonl', import.meta.url),
      'utf8',
    )
      .split('\n')
      .filter(Boolean)
      .slice(0, 14);
    const script = (commands: string[]) =>
      commands.map(cmd => `tools.exec_command({"cmd":${JSON.stringify(cmd)}});`).join('\n');
    const page = await readerOver('codex', [
      ...fixture,
      item(1, {
        type: 'custom_tool_call',
        status: 'completed',
        call_id: 'c1',
        name: 'exec',
        input: script(['bun test a', 'bun test b']),
      }),
      item(2, {
        type: 'custom_tool_call_output',
        call_id: 'c1',
        output: parts(record({ session_id: 11 }), record({ session_id: 12 }), record({ exit_code: 1 })),
      }),
      item(3, {
        type: 'custom_tool_call',
        status: 'completed',
        call_id: 'c2',
        name: 'exec',
        input: `tools.write_stdin({"session_id":11});\n${script(['bun test c'])}`,
      }),
      item(4, {
        type: 'custom_tool_call_output',
        call_id: 'c2',
        output: parts(record({ exit_code: 0 })),
      }),
      item(5, {
        type: 'custom_tool_call',
        status: 'completed',
        call_id: 'c3',
        name: 'exec',
        input: script(['bun test d']),
      }),
      item(6, {
        type: 'custom_tool_call_output',
        call_id: 'c3',
        output: parts(record({ session_id: 13 }).slice(0, 40)),
      }),
    ]).page('lead', {});
    const results = page.events.filter(event => event.kind === 'tool-result');
    const calls = page.events.filter(event => event.kind === 'tool-call');
    expect(results[0]).toMatchObject({ alsoRunning: [expect.any(String)], exitFailed: true });
    expect(results[0]?.kind === 'tool-result' && results[0].running).toEqual(expect.any(String));
    expect(results[0]?.kind === 'tool-result' && results[0].ended).toBeUndefined();
    expect(results[1]).toMatchObject({ ended: { failed: false } });
    expect(results[2]).toMatchObject({ endUnrecorded: true });
    expect(results[2]?.kind === 'tool-result' && results[2].ended).toBeUndefined();
    expect(calls[0]?.kind === 'tool-call' && calls[0].starts).toBeUndefined();
    expect(calls[1]).toMatchObject({ starts: true });
    expect(calls[1]?.kind === 'tool-call' && calls[1].polls).toEqual(expect.any(String));
    // the kind word stays (the fold reads it), the session number itself never leaves
    expect(calls[1]?.kind === 'tool-call' && calls[1].polls).toMatch(/^session:[0-9a-f]+$/u);
    expect(JSON.stringify(page)).not.toMatch(/session:[0-9]{1,3}\b/u);
  });
});
