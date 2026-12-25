import { describe, expect, test } from 'bun:test';
import type { TranscriptEvent } from '../../contract/index.ts';
import { openWorkIn } from '../../daemon/reader/lib/open-work.ts';

const WHOLE = true;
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
    expect(openWorkIn([asked(), answer()], WHOLE)).toBe('none');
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
        WHOLE,
      ),
    ).toBe('none');
  });

  test('is open when a background command was started and no end was reported', () => {
    expect(openWorkIn([asked(), ...started('b1', 'bx1'), answer('Waiting for the tests.')], WHOLE)).toBe('open');
  });

  test('is none when the background command was started and its end was reported', () => {
    expect(
      openWorkIn(
        [asked(), ...started('b1', 'bx1'), answer('Waiting.'), endNotice('bx1'), answer('Tests passed.')],
        WHOLE,
      ),
    ).toBe('none');
  });

  test('is open when two were started and only one ended', () => {
    expect(
      openWorkIn(
        [asked(), ...started('b1', 'bx1'), ...started('b2', 'bx2'), endNotice('bx1'), answer('One is done.')],
        WHOLE,
      ),
    ).toBe('open');
  });

  test('is none when the background command was ended by the ferret itself (KillShell)', () => {
    expect(
      openWorkIn(
        [asked(), ...started('b1', 'bx1'), call('k', 'KillShell', { shell_id: 'bx1' }), back('k', 'killed'), answer()],
        WHOLE,
      ),
    ).toBe('none');
  });

  test('is none when the background command was ended through the other id fields a stop call may carry (task_id, bash_id)', () => {
    for (const input of [{ task_id: 'bx1' }, { bash_id: 'bx1' }])
      expect(
        openWorkIn(
          [asked(), ...started('b1', 'bx1'), call('k', 'TaskStop', input), back('k', 'stopped'), answer()],
          WHOLE,
        ),
      ).toBe('none');
  });

  test('is open when a stop call names no task id at all: it ended nothing', () => {
    expect(
      openWorkIn(
        [asked(), ...started('b1', 'bx1'), call('k', 'KillShell', { shell_id: 7 }), back('k', 'killed'), answer()],
        WHOLE,
      ),
    ).toBe('open');
  });

  test('is none for a shell call whose input is no object at all: it asked for nothing in the background', () => {
    expect(openWorkIn([asked(), call('c1', 'Bash', 'ls'), back('c1', 'file.txt'), answer()], WHOLE)).toBe('none');
  });

  test('is open when a call asks for the background but the result names no task', () => {
    expect(
      openWorkIn(
        [asked(), call('b', 'Bash', { command: 'make', run_in_background: true }), back('b', 'started'), answer()],
        WHOLE,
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
      expect(openWorkIn([asked(), call('x', name, { any: 'thing' }), back('x', 'ok'), answer()], WHOLE)).toBe('open');
  });

  test('is open while a call has no result yet: the turn is mid-way', () => {
    expect(openWorkIn([asked(), call('b', 'Bash', { command: 'sleep 9' }), answer()], WHOLE)).toBe('open');
  });

  test("is open when the newest event is somebody else's, or a result, or a call, or nothing", () => {
    expect(openWorkIn([answer(), asked('and the other thing?')], WHOLE)).toBe('open');
    expect(openWorkIn([answer(), endNotice('bx1')], WHOLE)).toBe('open');
    expect(openWorkIn([call('r', 'Read', {}), back('r', 'x')], WHOLE)).toBe('open');
    expect(openWorkIn([answer(), call('r', 'Read', {})], WHOLE)).toBe('open');
    expect(openWorkIn([], WHOLE)).toBe('open');
  });

  test("is open when the newest line is the harness's own (a limit line, an API error), which is no answer: that turn was cut", () => {
    expect(openWorkIn([asked(), harnessLine("You've hit your limit · resets 3pm")], WHOLE)).toBe('open');
    expect(openWorkIn([asked(), harnessLine('API Error: 529 overloaded')], WHOLE)).toBe('open');
    expect(openWorkIn([asked(), harnessLine('No response requested.')], WHOLE)).toBe('open');
  });

  test('is open when an answer reads like a limit or API error sentence even if the harness did not flag it', () => {
    expect(openWorkIn([asked(), answer("You've hit your limit · resets 3pm")], WHOLE)).toBe('open');
    expect(openWorkIn([asked(), answer('API Error: Request timed out')], WHOLE)).toBe('open');
    expect(openWorkIn([asked(), answer('Claude usage limit reached. Your limit will reset at 3pm.')], WHOLE)).toBe(
      'open',
    );
  });

  test('is open when the answer is empty', () => {
    expect(openWorkIn([asked(), answer('   ')], WHOLE)).toBe('open');
  });

  test('is open when the transcript is not the whole one (the read was cut): a start outside it cannot be seen', () => {
    expect(openWorkIn([asked(), answer()], false)).toBe('open');
    expect(openWorkIn([asked(), answer()], true)).toBe('none');
  });

  test('is open for a command Claude itself moved to the background, until its end is reported (a message arrived, or its own timeout)', () => {
    const movedBy = (id: string, text: string): TranscriptEvent[] => [
      call(id, 'Bash', { command: 'make' }),
      back(id, text),
    ];
    const message =
      'Command was moved to the background (ID: bx9) so that a message that arrived while it was running can reach you.';
    const timeout = 'Command did not complete within its 120s timeout and was moved to the background (ID: bx8).';
    expect(openWorkIn([asked(), ...movedBy('m1', message), answer()], WHOLE)).toBe('open');
    expect(openWorkIn([asked(), ...movedBy('m2', timeout), answer()], WHOLE)).toBe('open');
    expect(openWorkIn([asked(), ...movedBy('m1', message), endNotice('bx9'), answer()], WHOLE)).toBe('none');
    expect(openWorkIn([asked(), ...movedBy('m2', timeout), endNotice('bx8'), answer()], WHOLE)).toBe('none');
    expect(openWorkIn([asked(), ...movedBy('m1', message), endNotice('bx8'), answer()], WHOLE)).toBe('open');
  });

  test('is open for any shell result whose first lines say background but name no task', () => {
    expect(
      openWorkIn(
        [asked(), call('b', 'Bash', { command: 'x' }), back('b', 'Started in the background; check later.'), answer()],
        WHOLE,
      ),
    ).toBe('open');
  });

  test('is open when a task notice names no end status, or one that is not an end: the command may still be running', () => {
    const notice = (status: string): TranscriptEvent =>
      asked(`<task-notification><task-id>bx1</task-id>${status}<summary>needs input</summary></task-notification>`);
    for (const status of ['', '<status>running</status>', '<status>waiting_for_input</status>'])
      expect(openWorkIn([asked(), ...started('b1', 'bx1'), notice(status), answer()], WHOLE)).toBe('open');
    for (const status of ['completed', 'failed', 'killed'])
      expect(
        openWorkIn([asked(), ...started('b1', 'bx1'), notice(`<status>${status}</status>`), answer()], WHOLE),
      ).toBe('none');
  });

  test('is open when the transcript holds a /clear: background work goes on across it, in the file before', () => {
    const cleared = asked('<command-name>/clear</command-name><command-message>clear</command-message>');
    expect(openWorkIn([cleared, answer()], WHOLE)).toBe('open');
    expect(openWorkIn([asked(), answer(), cleared, answer()], WHOLE)).toBe('open');
  });

  test('ignores work begun before the last start (it died with its process) and counts what came after', () => {
    const stamped = (events: TranscriptEvent[], at: string): TranscriptEvent[] =>
      events.map(event => ({ ...event, timestamp: at }) as TranscriptEvent);
    const before = stamped(started('b1', 'bx1'), '2026-12-20T01:00:00Z');
    const after = stamped(started('b2', 'bx2'), '2026-12-20T03:00:00Z');
    const since = Date.parse('2026-12-20T02:00:00Z');
    expect(openWorkIn([asked(), ...before, answer()], WHOLE, since)).toBe('none');
    expect(openWorkIn([asked(), ...before, ...after, answer()], WHOLE, since)).toBe('open');
    expect(openWorkIn([asked(), ...before, answer()], WHOLE)).toBe('open');
    // a call with no time is never ignored
    expect(openWorkIn([asked(), ...started('b3', 'bx3'), answer()], WHOLE, since)).toBe('open');
  });

  test('is open after a skill: it can run in the background and report later', () => {
    expect(openWorkIn([asked(), call('s', 'Skill', { skill: 'x' }), back('s', 'loaded'), answer()], WHOLE)).toBe(
      'open',
    );
  });
});
