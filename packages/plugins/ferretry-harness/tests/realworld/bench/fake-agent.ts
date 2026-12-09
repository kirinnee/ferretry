// A FAKE ACP agent for the benchmark's fake-provider path: speaks ACP v1 over stdio, "solves" the wordstat task by
// rewriting cli.ts and adding a test (exactly what a good model would do), and reports provider-style usage.
// FY_BENCH_FAKE=wrong makes it fail the task, so the pass/fail judge is proven to be able to say no.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

let cwd = process.cwd();
const send = (message: Record<string, unknown>): void =>
  void process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const update = (value: Record<string, unknown>): void =>
  send({ method: 'session/update', params: { sessionId: 's1', update: value } });

/** What a good model would do to the wordstat repo; `wrong` leaves it untouched. */
export function solve(dir: string, wrong: boolean): void {
  if (wrong) return;
  const file = join(dir, 'cli.ts');
  let source = readFileSync(file, 'utf8');
  source = source.replace(
    "  return render(count(readFileSync(file, 'utf8')));",
    "  const stats = count(readFileSync(file, 'utf8'));\n  return argv.includes('--json') ? JSON.stringify(stats) : render(stats);",
  );
  writeFileSync(file, source);
  writeFileSync(
    join(dir, 'json.test.ts'),
    "import { expect, test } from 'bun:test';\nimport { main } from './cli.ts';\n\ntest('--json', () => {\n  expect(JSON.parse(main(['cli.test.ts', '--json']))).toHaveProperty('words');\n});\n",
  );
}

function prompt(id: number | string): void {
  update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'edit cli.ts', kind: 'edit', status: 'in_progress' });
  solve(cwd, process.env.FY_BENCH_FAKE === 'wrong');
  update({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'bun test', kind: 'execute', status: 'in_progress' });
  if (process.env.FY_BENCH_FAKE === 'compact') update({ sessionUpdate: 'compaction', trigger: 'auto' });
  update({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Added --json and a test; tests pass.' },
  });
  send({
    id,
    result: { stopReason: 'end_turn', usage: { inputTokens: 1200, outputTokens: 340, cachedReadTokens: 800 } },
  });
}

async function serve(): Promise<void> {
  let held = '';
  for await (const chunk of Bun.stdin.stream()) {
    held += new TextDecoder().decode(chunk);
    for (let feed = held.indexOf('\n'); feed >= 0; feed = held.indexOf('\n')) {
      const line = held.slice(0, feed).trim();
      held = held.slice(feed + 1);
      if (line === '') continue;
      const message = JSON.parse(line) as { id?: number | string; method?: string; params?: { cwd?: string } };
      if (message.method === 'initialize')
        send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      else if (message.method === 'session/new') {
        cwd = message.params?.cwd ?? cwd;
        send({ id: message.id, result: { sessionId: 's1' } });
      } else if (message.method === 'session/prompt') prompt(message.id as number | string);
      else if (message.method === 'session/close') process.exit(0);
    }
  }
}

if (import.meta.main) await serve();
