import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchCommand } from '../../daemon/lib/harness/launch.ts';

/**
 * THE REAL CLAUDE, ON A TEST SERVER, AGAINST A MADE-UP MODEL. A loop run counts only the ferrets Ferretry starts, so a member is launched
 * with ONE extra `--disallowed-tools` flag beside the owner's own words. What that does is read here from what Claude itself SENDS to the
 * model (its tool list) and from what it answers a tool call (a refused call says so), never from what the flag looks like.
 *
 * Runs only where `FY_REAL_CLAUDE` names a Claude program (the npm package `@anthropic-ai/claude-code-linux-x64`, the version the
 * fleet runs) and no sign-in or real model is used: a made-up endpoint answers, with an invented key. No server has a `claude` on its
 * own, and the owner's computer is never asked. A new Claude version that adds a tool turns the "known tools" row red, and that is the
 * point: someone then says whether the new name starts agents.
 */
const CLAUDE = process.env.FY_REAL_CLAUDE;
const real = CLAUDE !== undefined && CLAUDE !== '';

/** Every name the tool list of 2.1.353 holds, and what each does. A name outside this table is NEW: say, in this table, if it starts agents. */
const KNOWN_TOOLS: Readonly<
  Record<
    string,
    'starts agents' | 'does not start agents' | 'a skill that forks is not proven held back; the net sees its files'
  >
> = {
  Agent: 'starts agents',
  Workflow: 'starts agents',
  RemoteTrigger: 'starts agents',
  Task: 'starts agents',
  Bash: 'does not start agents',
  Edit: 'does not start agents',
  Read: 'does not start agents',
  Write: 'does not start agents',
  Skill: 'a skill that forks is not proven held back; the net sees its files',
  ToolSearch: 'does not start agents',
  WebFetch: 'does not start agents',
  WebSearch: 'does not start agents',
  NotebookEdit: 'does not start agents',
  ListAgents: 'does not start agents',
  SendMessage: 'does not start agents',
  ReportFindings: 'does not start agents',
  ScheduleWakeup: 'does not start agents',
  CronCreate: 'does not start agents',
  CronDelete: 'does not start agents',
  CronList: 'does not start agents',
  EnterWorktree: 'does not start agents',
  ExitWorktree: 'does not start agents',
  Monitor: 'does not start agents',
  TaskStop: 'does not start agents',
  DeferredToolPlaceholder: 'does not start agents',
};

interface Seen {
  readonly tools: readonly string[];
  readonly results: readonly string[];
}

/** One run of Claude against the made-up model; `call` is the Bash command the model "decides" to run, when there is one. */
async function run(flags: readonly string[], call?: string): Promise<Seen> {
  const tools: string[] = [];
  const results: string[] = [];
  const sse = (events: readonly [string, unknown][]): Response =>
    new Response(events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(''), {
      headers: { 'content-type': 'text/event-stream' },
    });
  const text = (words: string): Response =>
    sse([
      [
        'message_start',
        {
          type: 'message_start',
          message: {
            id: 'msg_a',
            type: 'message',
            role: 'assistant',
            model: 'claude-sonnet-5-5',
            content: [],
            stop_reason: null,
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        },
      ],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: words } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }],
      ['message_stop', { type: 'message_stop' }],
    ]);
  const toolUse = (command: string): Response =>
    sse([
      [
        'message_start',
        {
          type: 'message_start',
          message: {
            id: 'msg_b',
            type: 'message',
            role: 'assistant',
            model: 'claude-sonnet-5-5',
            content: [],
            stop_reason: null,
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        },
      ],
      [
        'content_block_start',
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} },
        },
      ],
      [
        'content_block_delta',
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command }) },
        },
      ],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 1 } }],
      ['message_stop', { type: 'message_stop' }],
    ]);
  const server = Bun.serve({
    port: 0,
    fetch: async request => {
      const body = (await request.json().catch(() => ({}))) as {
        tools?: { name: string }[];
        messages?: { role: string; content: unknown }[];
      };
      if (body.tools !== undefined && body.tools.length > 0 && tools.length === 0)
        tools.push(...body.tools.map(tool => tool.name));
      const last = body.messages?.at(-1);
      const content = Array.isArray(last?.content) ? (last.content as { type?: string; content?: unknown }[]) : [];
      const result = content.find(block => block.type === 'tool_result');
      if (result !== undefined) {
        results.push(JSON.stringify(result.content));
        return text('done');
      }
      return call !== undefined && body.tools !== undefined && body.tools.length > 0 ? toolUse(call) : text('hello');
    },
  });
  const folder = mkdtempSync(join(tmpdir(), 'fy-real-claude-'));
  const config = join(folder, 'config');
  mkdirSync(config);
  const work = join(folder, 'work');
  mkdirSync(work);
  try {
    const proc = Bun.spawn(
      [
        CLAUDE as string,
        '-p',
        'hi',
        '--model',
        'claude-sonnet-5-5',
        '--permission-mode',
        'bypassPermissions',
        ...flags,
      ],
      {
        cwd: work,
        env: {
          PATH: process.env.PATH ?? '',
          HOME: folder,
          CLAUDE_CONFIG_DIR: config,
          ANTHROPIC_BASE_URL: `http://127.0.0.1:${String(server.port)}`,
          ANTHROPIC_API_KEY: 'sk-ant-invented',
          DISABLE_AUTOUPDATER: '1',
          DISABLE_TELEMETRY: '1',
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    const timer = setTimeout(() => proc.kill('SIGTERM'), 45_000);
    await proc.exited;
    clearTimeout(timer);
  } finally {
    await server.stop(true);
  }
  return { tools, results };
}

const OWNERS = '--disallowed-tools=Bash(git push *)';
/** The two flags of a launch, exactly as the launch builder writes them (read from it, never copied). */
const words = (holdAgents: boolean): readonly string[] =>
  launchCommand({
    binary: 'claude',
    home: '/h',
    permissionMode: 'auto',
    conversation: { kind: 'new', id: 'c1' },
    holdAgents,
  }).filter(word => word.startsWith('--disallowed-tools'));
const PLAIN = words(false);
const HELD = words(true);

describe.skipIf(!real)('the real Claude against a made-up model: what a member is launched with', () => {
  const sent: { plain?: Seen; held?: Seen; both?: Seen } = {};

  test('every tool Claude sends is a name this table knows: a new one must be said to start agents or not', async () => {
    sent.plain = await run(PLAIN);
    const unknown = sent.plain.tools.filter(name => KNOWN_TOOLS[name] === undefined);
    expect(sent.plain.tools.length).toBeGreaterThan(3);
    expect(unknown).toEqual([]);
  }, 60_000);

  test('the member’s extra flag takes every tool that starts agents away, and only those', async () => {
    sent.held = await run(HELD);
    const plain = sent.plain?.tools ?? [];
    const starters = Object.entries(KNOWN_TOOLS)
      .filter(([, kind]) => kind === 'starts agents')
      .map(([name]) => name);
    expect(sent.held.tools.filter(name => starters.includes(name))).toEqual([]);
    expect(sent.held.tools).toEqual(plain.filter(name => !starters.includes(name)));
  }, 60_000);

  test('the owner’s own flag beside ours: both stand (Claude adds repeated flags up), and the owner’s rule still refuses `git push`, not `git status`', async () => {
    const pushed = await run([OWNERS, ...HELD], 'git push x');
    const status = await run([OWNERS, ...HELD], 'git status');
    expect(pushed.tools.includes('Agent')).toBe(false);
    expect(pushed.tools.includes('Bash')).toBe(true);
    expect(pushed.results.join(' ').toLowerCase()).toMatch(/denied|permission|not allowed|blocked/u);
    expect(status.results.join(' ').toLowerCase()).not.toMatch(/denied|permission to use/u);
    expect(status.results.length).toBeGreaterThan(0);
  }, 120_000);
});
