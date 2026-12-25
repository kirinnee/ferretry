import { describe, expect, test } from 'bun:test';
import type { TranscriptEvent } from '../../contract/index.ts';
import { openWorkIn } from '../../daemon/reader/lib/open-work.ts';

const WINDOW = 2_000;
const answer = (text = 'Done. Everything is merged.'): TranscriptEvent => ({
  kind: 'message',
  role: 'assistant',
  text,
});
const harnessLine = (text: string): TranscriptEvent => ({
  kind: 'message',
  role: 'assistant',
  text,
  inputSource: 'harness',
});
const asked = (text = 'please run the tests'): TranscriptEvent => ({ kind: 'message', role: 'user', text });
const call = (id: string, name: string, input: unknown): TranscriptEvent => ({
  kind: 'tool-call',
  role: 'assistant',
  call: { id, name, input: input as never },
});
const back = (callId: string, text: string): TranscriptEvent => ({
  kind: 'tool-result',
  role: 'tool',
  result: { callId, content: text, text, isError: false },
});
const started = (id: string, taskId: string): TranscriptEvent[] => [
  call(id, 'Bash', { command: 'bun test', run_in_background: true }),
  back(id, `Command running in background with ID: ${taskId}. Output is being written to: /tmp/${taskId}.output`),
];
const endNotice = (taskId: string, exit = 0): TranscriptEvent =>
  asked(
    `<task-notification><task-id>${taskId}</task-id><status>completed</status><summary>Background command "bun test" completed (exit code ${exit})</summary></task-notification>`,
  );

describe('whether a ferret at rest still has work of its own open (openWorkIn)', () => {
  test('is none when it only answered, with no tool call at all', () => {
    expect(openWorkIn([asked(), answer()], WINDOW)).toBe('none');
  });

  test('is none after file and search tools and a foreground shell command, each answered', () => {
    expect(
      openWorkIn(
        [
          asked(),
          call('r', 'Read', { file_path: '/a' }),
          back('r', 'text'),
          call('g', 'Grep', { pattern: 'x' }),
          back('g', 'a:1'),
          call('b', 'Bash', { command: 'git status' }),
          back('b', 'On branch main'),
          answer(),
        ],
        WINDOW,
      ),
    ).toBe('none');
  });

  test('is open when a background command was started and no end was reported', () => {
    expect(openWorkIn([asked(), ...started('b1', 'bx1'), answer('Waiting for the tests.')], WINDOW)).toBe('open');
  });

  test('is none when the background command was started and its end was reported', () => {
    expect(
      openWorkIn(
        [asked(), ...started('b1', 'bx1'), answer('Waiting.'), endNotice('bx1'), answer('Tests passed.')],
        WINDOW,
      ),
    ).toBe('none');
  });

  test('is open when two were started and only one ended', () => {
    expect(
      openWorkIn(
        [asked(), ...started('b1', 'bx1'), ...started('b2', 'bx2'), endNotice('bx1'), answer('One is done.')],
        WINDOW,
      ),
    ).toBe('open');
  });

  test('is none when the background command was ended by the ferret itself (KillShell)', () => {
    expect(
      openWorkIn(
        [asked(), ...started('b1', 'bx1'), call('k', 'KillShell', { shell_id: 'bx1' }), back('k', 'killed'), answer()],
        WINDOW,
      ),
    ).toBe('none');
  });

  test('is open when a call asks for the background but the result names no task', () => {
    expect(
      openWorkIn(
        [asked(), call('b', 'Bash', { command: 'make', run_in_background: true }), back('b', 'started'), answer()],
        WINDOW,
      ),
    ).toBe('open');
  });

  test('is open for any tool shape it does not know leaves nothing behind: a monitor, a helper, a timer, a wake-up, a cron entry, an MCP tool, a Codex call', () => {
    for (const name of [
      'Monitor',
      'Task',
      'Agent',
      'ScheduleWakeup',
      'CronCreate',
      'mcp__ferretry__terminal_open',
      'exec_command',
    ])
      expect(openWorkIn([asked(), call('x', name, { any: 'thing' }), back('x', 'ok'), answer()], WINDOW)).toBe('open');
  });

  test('is open while a call has no result yet: the turn is mid-way', () => {
    expect(openWorkIn([asked(), call('b', 'Bash', { command: 'sleep 9' }), answer()], WINDOW)).toBe('open');
  });

  test("is open when the newest event is somebody else's, or a result, or a call, or nothing", () => {
    expect(openWorkIn([answer(), asked('and the other thing?')], WINDOW)).toBe('open');
    expect(openWorkIn([answer(), endNotice('bx1')], WINDOW)).toBe('open');
    expect(openWorkIn([call('r', 'Read', {}), back('r', 'x')], WINDOW)).toBe('open');
    expect(openWorkIn([answer(), call('r', 'Read', {})], WINDOW)).toBe('open');
    expect(openWorkIn([], WINDOW)).toBe('open');
  });

  test("is open when the newest line is the harness's own (a limit line, an API error), which is no answer: that turn was cut", () => {
    expect(openWorkIn([asked(), harnessLine("You've hit your limit · resets 3pm")], WINDOW)).toBe('open');
    expect(openWorkIn([asked(), harnessLine('API Error: 529 overloaded')], WINDOW)).toBe('open');
    expect(openWorkIn([asked(), harnessLine('No response requested.')], WINDOW)).toBe('open');
  });

  test('is open when an answer reads like a limit or API error sentence even if the harness did not flag it', () => {
    expect(openWorkIn([asked(), answer("You've hit your limit · resets 3pm")], WINDOW)).toBe('open');
    expect(openWorkIn([asked(), answer('API Error: Request timed out')], WINDOW)).toBe('open');
    expect(openWorkIn([asked(), answer('Claude usage limit reached. Your limit will reset at 3pm.')], WINDOW)).toBe(
      'open',
    );
  });

  test('is open when the answer is empty', () => {
    expect(openWorkIn([asked(), answer('   ')], WINDOW)).toBe('open');
  });

  test('is open when the window is full: a start outside it cannot be seen', () => {
    const filler = Array.from({ length: 9 }, () => answer('step'));
    expect(openWorkIn([...filler, answer()], 10)).toBe('open');
    expect(openWorkIn([...filler.slice(1), answer()], 10)).toBe('none');
  });
});
