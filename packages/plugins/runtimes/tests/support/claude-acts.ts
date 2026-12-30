/**
 * TEST-ONLY. What the stand-in `claude` (`claude-turns.ts`) does beside talking, each thing the way Claude Code does it, because the daemon
 * tells a job of the ferret from a helper of the tool by exactly these shapes:
 *   - a command left in the BACKGROUND is a shell that was handed one line, hears nothing, and writes to `tasks/<id>.output`;
 *   - the TOOLS SERVER (`fy mcp serve`) is a child the tool talks to over its two lines, for as long as the tool runs;
 *   - a login AT ITS LIMIT is one record of the tool's own in the transcript, and the words of it on the screen.
 */
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export type Act =
  | { readonly act: 'job'; readonly command: string }
  /** `through`: a program that starts the server itself, as the server from before an update does with the one after it. */
  | { readonly act: 'tools'; readonly through?: readonly string[] }
  | { readonly act: 'call'; readonly tool: string; readonly with: Readonly<Record<string, unknown>> }
  /** `asks`: what stands on the screen after it, instead of the prompt. */
  | { readonly act: 'limit'; readonly resetsAt: number; readonly asks?: keyof typeof QUESTIONS };

/** The shell line Claude Code 2.1.353 wraps a command in, with one of the pieces it puts before it: the daemon reads what the line would still do. */
const wrapped = (command: string): string =>
  `source /home/user/.claude/shell-snapshots/snapshot-bash-1761700000-ab12cd.sh 2>/dev/null || true && { \\builtin unalias -- 'which'; \\builtin unset -f -- 'which'; } >/dev/null 2>&1 || true && eval '${command.replaceAll("'", `'"'"'`)}' < /dev/null && pwd -P >| /tmp/claude-d9b0-cwd`;

export class ClaudeActs {
  readonly #folder = path.join(tmpdir(), `claude-acts-${String(process.pid)}`, 'tasks');
  #jobs = 0;
  #tools: { ask(method: string, params: unknown): Promise<unknown> } | undefined;

  /** Starts a command as a background call: the tool goes on, and nothing is said when it ends. */
  job(command: string): void {
    this.#jobs += 1;
    mkdirSync(this.#folder, { recursive: true });
    const output = openSync(path.join(this.#folder, `b${String(this.#jobs)}.output`), 'a');
    // Claude marks every command it runs with this variable, and none of the servers it keeps.
    const env = { ...process.env, CLAUDE_CODE_CHILD_SESSION: '1' };
    Bun.spawn(['/bin/bash', '-c', wrapped(command)], { stdin: 'ignore', stdout: output, stderr: output, env });
    closeSync(output);
  }

  /** Starts a tools server, which lives until this program ends or it is ended. */
  async tools(through: readonly string[] = ['fy', 'mcp', 'serve']): Promise<void> {
    const child = Bun.spawn([...through], { stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' });
    const waiting = new Map<number, (answer: unknown) => void>();
    void (async () => {
      let text = '';
      const letters = new TextDecoder();
      for await (const bytes of child.stdout) {
        text += letters.decode(bytes, { stream: true });
        const lines = text.split('\n');
        text = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.startsWith('{')) continue;
          const answer = JSON.parse(line) as { id?: number };
          if (answer.id !== undefined) waiting.get(answer.id)?.(answer);
        }
      }
    })();
    let id = 0;
    const tools = {
      ask: async (method: string, params: unknown): Promise<unknown> => {
        id += 1;
        const { promise, resolve } = Promise.withResolvers<unknown>();
        waiting.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        await child.stdin.flush();
        return await promise;
      },
    };
    await tools.ask('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'claude-code', version: '2.1.353' },
    });
    this.#tools = tools;
  }

  /** Calls one of Ferretry's tools through the server started last, and answers what came back. */
  async call(tool: string, args: unknown): Promise<string> {
    if (this.#tools === undefined) throw new Error('no tools server was started');
    const answer = JSON.stringify(await this.#tools.ask('tools/call', { name: tool, arguments: args }));
    // A call that failed ends this program with its words on the screen: the test then says what is missing, and why.
    if (/"(?:error|isError)":(?!false)/u.test(answer)) throw new Error(`${tool}: ${answer}`);
    return answer;
  }
}

/** The record Claude Code 2.1.353 writes at a usage limit (`tests/fixtures/claude-2.1.353-limit`), with what of it is read. */
export const limitRecord = (resetsAt: number) => ({
  message: {
    model: '<synthetic>',
    role: 'assistant',
    stop_reason: 'stop_sequence',
    content: [{ type: 'text', text: LIMIT_WORDS }],
  },
  apiError: 'usage_limit_reached',
  apiErrorParams: {
    rate_limit_info: { status: 'rejected', resetsAt, rateLimitType: 'five_hour' },
    limit_kind: 'session',
  },
  error: 'rate_limit',
  isApiErrorMessage: true,
  apiErrorStatus: 429,
});
export const LIMIT_WORDS = "You've hit your 5-hour limit";

const RULE = '─'.repeat(80);
/** Two questions of Claude Code 2.1.353, row by row as it draws them (`plugins/claude-code/tests/fixtures`). */
export const QUESTIONS = {
  /** What it asks at a limit. */
  limit: [
    '❯ /rate-limit-options',
    '',
    RULE,
    '  What do you want to do?',
    '',
    '  ❯ 1. Stop and wait for limit to reset',
    '    2. Wait here, then continue automatically at 11:16pm',
    '    3. Upgrade your plan',
    '',
    '  enter to confirm · esc to cancel',
  ],
  /** What it asks before a command. */
  permission: [
    '● Bash(echo made-up-text >> notes.txt)',
    '  ⎿  Waiting…',
    '',
    RULE,
    ' Bash command',
    ' rig work',
    '╌'.repeat(80),
    ' echo made-up-text >> notes.txt',
    '╌'.repeat(80),
    ' Rule Bash(echo *) from command line arguments overrides auto mode.',
    ' /permissions to let auto mode decide',
    '',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. No',
    '',
    ' tab to amend · esc to cancel',
  ],
} as const;
