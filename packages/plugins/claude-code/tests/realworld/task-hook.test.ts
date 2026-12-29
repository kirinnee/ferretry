/** Real Claude, a disposable home and Git repo, a loopback model, and a private daemon socket. No login is used. */
import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLAUDE_SIGNAL_HOOKS } from '../../daemon/lib/harness/signal-hook.ts';
import { FERRET_SESSIONS_FOLDER, taskAskCommand } from '@ferretry/core-ferrets/contract';
import { fakeDaemon, runHook } from '../support/signal-hook.ts';

const binary = process.env.CLAUDE_TASK_HOOK_BINARY;
const USER = 'HAND_OVER_PROOF';
const REMINDER = 'Remember to triage this wish before work.';
const REASON = 'Triage the task before handing this work over.';
const COMMAND = 'git -c user.name=Synthetic -c user.email=synthetic@example.test commit -qm proof';
const sse = (event: string, data: unknown) =>
  `event: ${event}\ndata: ${JSON.stringify({ type: event, ...(data as object) })}\n\n`;

function model() {
  const bodies: Record<string, unknown>[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      if (new URL(request.url).pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
      const tools = body.tools as { name: string }[] | undefined;
      const main = tools?.some(tool => tool.name === 'Bash') === true;
      if (main) bodies.push(body);
      const used = JSON.stringify(body.messages).includes('toolu_proof');
      const block =
        main && !used
          ? {
              type: 'tool_use',
              id: 'toolu_proof',
              name: 'Bash',
              input: { command: COMMAND, description: 'Make the synthetic proof commit' },
            }
          : { type: 'text', text: 'Proof complete.' };
      const message = {
        id: 'msg_proof',
        type: 'message',
        role: 'assistant',
        model: 'claude-synthetic',
        content: [block],
        stop_reason: block.type === 'tool_use' ? 'tool_use' : 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 10 },
      };
      if (body.stream !== true) return Response.json(message);
      const content =
        block.type === 'tool_use'
          ? { type: 'tool_use', id: 'toolu_proof', name: 'Bash', input: {} }
          : { type: 'text', text: '' };
      const delta =
        block.type === 'tool_use'
          ? {
              type: 'input_json_delta',
              partial_json: JSON.stringify({ command: COMMAND, description: 'Make the synthetic proof commit' }),
            }
          : { type: 'text_delta', text: 'Proof complete.' };
      return new Response(
        [
          sse('message_start', { message: { ...message, content: [], stop_reason: null } }),
          sse('content_block_start', { index: 0, content_block: content }),
          sse('content_block_delta', { index: 0, delta }),
          sse('content_block_stop', { index: 0 }),
          sse('message_delta', {
            delta: { stop_reason: message.stop_reason, stop_sequence: null },
            usage: { output_tokens: 10 },
          }),
          sse('message_stop', {}),
        ].join(''),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  return { server, bodies };
}

async function proof(mode: 'deny' | 'away' | 'ask') {
  if (binary === undefined) throw new Error('CLAUDE_TASK_HOOK_BINARY must name Claude Code 2.1.353');
  const root = await mkdtemp(join(tmpdir(), 'claude-task-proof-'));
  const work = join(root, 'work');
  const home = join(root, 'home');
  const fy = join(root, 'fy');
  await mkdir(work);
  await mkdir(home);
  await mkdir(join(fy, 'run'), { recursive: true });
  await mkdir(join(fy, FERRET_SESSIONS_FOLDER, 'synthetic-session'), { recursive: true });
  expect(await Bun.spawn(['git', 'init', '-q', work]).exited).toBe(0);
  await writeFile(join(work, 'proof.txt'), 'synthetic proof\n');
  expect(await Bun.spawn(['git', '-C', work, 'add', 'proof.txt']).exited).toBe(0);
  await writeFile(
    join(home, '.claude.json'),
    JSON.stringify({
      hasCompletedOnboarding: true,
      skipDangerousModePermissionPrompt: true,
      projects: { [work]: { hasTrustDialogAccepted: true } },
    }),
  );
  const asked: unknown[] = [];
  const daemon =
    mode === 'away'
      ? undefined
      : Bun.serve({
          unix: join(fy, 'run/fyd.sock'),
          async fetch(request) {
            const body = (await request.json()) as { event?: string };
            if (new URL(request.url).pathname !== '/v1/ferrets/hook-ask') return Response.json({});
            asked.push(body);
            if (body.event === 'prompt')
              return Response.json({
                hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: REMINDER },
              });
            return mode === 'deny'
              ? Response.json({
                  hookSpecificOutput: {
                    hookEventName: 'PreToolUse',
                    permissionDecision: 'deny',
                    permissionDecisionReason: REASON,
                  },
                })
              : Response.json({});
          },
        });
  const fake = model();
  try {
    const args = [
      '-p',
      USER,
      '--model',
      'sonnet',
      '--tools',
      'Bash',
      '--setting-sources',
      '',
      '--settings',
      JSON.stringify({ hooks: CLAUDE_SIGNAL_HOOKS }),
      '--permission-mode',
      mode === 'ask' ? 'default' : 'bypassPermissions',
      '--output-format',
      'json',
      '--max-turns',
      '3',
    ];
    const child = Bun.spawn([binary, ...args], {
      cwd: work,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: home,
        CLAUDE_CONFIG_DIR: join(home, '.claude'),
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${fake.server.port}`,
        ANTHROPIC_API_KEY: 'sk-ant-synthetic-not-a-key',
        FY_HOME: fy,
        FY_SESSION_TOKEN: 'fys_synthetic-token',
        FY_SESSION_ID: 'synthetic-session',
        NO_PROXY: '127.0.0.1',
        DISABLE_AUTOUPDATER: '1',
        DISABLE_TELEMETRY: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      },
    });
    const timer = setTimeout(() => child.kill(), 90_000);
    let out: string;
    let err: string;
    let code: number;
    try {
      [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
    } finally {
      clearTimeout(timer);
    }
    expect({ code, err }).toEqual({ code: 0, err: '' });
    const committed =
      (await Bun.spawn(['git', '-C', work, 'rev-parse', '--verify', 'HEAD'], { stdout: 'ignore', stderr: 'ignore' })
        .exited) === 0;
    return { bodies: fake.bodies, asked, out, committed };
  } finally {
    fake.server.stop(true);
    daemon?.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}

describe.skipIf(binary === undefined)('task hooks on Claude Code 2.1.353', () => {
  test('the model gets a separate reminder and refusal, and Git never commits', async () => {
    const result = await proof('deny');
    expect(result.committed).toBe(false);
    expect(result.asked).toContainEqual({ event: 'prompt' });
    expect(result.asked).toContainEqual({ event: 'hand-over' });
    expect(JSON.stringify(result.bodies[0])).toContain(REMINDER);
    expect(JSON.stringify(result.bodies.at(-1))).toContain(REASON);
    const first = result.bodies[0]?.messages as { role: string; content: unknown }[];
    const ownWords = first
      .filter(message => message.role === 'user')
      .flatMap(message =>
        typeof message.content === 'string'
          ? [message.content]
          : Array.isArray(message.content)
            ? message.content.map(block => (block as { text?: string }).text ?? '')
            : [],
      );
    expect(ownWords).toContain(USER);
    expect(ownWords).not.toContain(REMINDER);
  }, 120_000);
  test('the same commit goes through with no daemon', async () => {
    expect((await proof('away')).committed).toBe(true);
  }, 120_000);
  test('a silent task hook grants no permission to the shell tool', async () => {
    const result = await proof('ask');
    expect(result.committed).toBe(false);
    expect(result.out).toContain('permission_denials');
    expect(result.out).toContain('Bash');
  }, 120_000);
});

describe('the time of the task hook', () => {
  test('a command that hands nothing over is read in milliseconds', async () => {
    const elapsed: number[] = [];
    for (let n = 0; n < 50; n++) {
      const start = performance.now();
      await runHook(taskAskCommand('hand-over'), {}, { stdin: '{"tool_input":{"command":"cat README.md"}}' });
      elapsed.push(performance.now() - start);
    }
    elapsed.sort((a, b) => a - b);
    console.info(`task hook elapsed: median=${elapsed[25]?.toFixed(2)}ms p95=${elapsed[47]?.toFixed(2)}ms`);
    // The start of a process on a loaded host or a Mac can dominate the local look.
    expect(elapsed[25]).toBeLessThan(200);
  });
  test('a daemon that never answers holds a hand-over for two seconds', async () => {
    const home = await mkdtemp(join(tmpdir(), 'task-hook-late-'));
    const daemon = await fakeDaemon(home, () => new Promise<Response>(() => {}));
    try {
      const start = performance.now();
      const env = { FY_HOME: home, FY_SESSION_TOKEN: 'fys_made-up-token' };
      const result = await runHook(taskAskCommand('hand-over'), env, {
        stdin: '{"tool_input":{"command":"git push"}}',
      });
      expect(result.code).toBe(0);
      expect(performance.now() - start).toBeLessThan(3_000);
    } finally {
      daemon.stop();
      await rm(home, { recursive: true, force: true });
    }
  });
});
