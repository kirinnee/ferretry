import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FERRET_SESSIONS_FOLDER, taskAskCommand } from '@ferretry/core-ferrets/contract';
import { HAND_OVER_COMMANDS, PASSING_COMMANDS } from '@ferretry/core-ferrets/contract/testing';
import { fakeDaemon, runHook as shellHook } from '../support/signal-hook.ts';

let repo = '';
beforeAll(async () => {
  repo = await mkdtemp(join(tmpdir(), 'task-hook-repo-'));
  for (const folder of [repo, join(repo, 'x')]) {
    await mkdir(folder, { recursive: true });
    const child = Bun.spawn(['git', 'init', '-q', folder], { stdout: 'ignore', stderr: 'pipe' });
    expect(await child.exited).toBe(0);
  }
});
afterAll(async () => {
  await rm(repo, { recursive: true, force: true });
});
const runHook: typeof shellHook = (command, env, options = {}) => shellHook(command, env, { cwd: repo, ...options });
const awayEnv = { FY_HOME: '/nonexistent', FY_SESSION_TOKEN: 'fys_made-up-token' };

const DENY =
  '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Triage the task first."}}';
const REMINDER =
  '{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"Triage the wish before work."}}';
const AWAY = '{"systemMessage":"Ferretry did not answer, so this went through without a look at its task."}';
const UNREAD =
  '{"systemMessage":"Ferretry could not read this command, so it went through without a look at its task."}';
const TOKEN = 'fys_made-up-token';
/** Where a computer keeps its own tools: on a Mac, Apple's sed and no GNU one. */
const SYSTEM_TOOLS = '/usr/bin:/bin:/run/current-system/sw/bin';

// Both harnesses run the same shell contract; the Codex twin also moves PATH to the fixed system folders.
function taskHookCases(make: (event: 'prompt' | 'hand-over', firstOnPath?: string) => string) {
  describe('a task ask through the real shell and Unix socket', () => {
    test.each(HAND_OVER_COMMANDS)('asks only the event word for %s', async command => {
      const home = await mkdtemp(join(tmpdir(), 'task-hook-'));
      const daemon = await fakeDaemon(home, async () => new Response(DENY));
      try {
        const result = await runHook(
          make('hand-over'),
          { FY_HOME: home, FY_SESSION_TOKEN: TOKEN },
          {
            stdin: JSON.stringify({
              description: 'anything',
              tool_input: { command, description: 'private' },
              command: 'git status',
            }),
          },
        );
        expect(result).toEqual({ code: 0, out: `${DENY}\n`, err: '' });
        expect(daemon.seen).toEqual([
          {
            method: 'POST',
            path: '/v1/ferrets/hook-ask',
            authorization: `Bearer ${TOKEN}`,
            body: '{"event":"hand-over"}',
          },
        ]);
      } finally {
        daemon.stop();
        await rm(home, { recursive: true, force: true });
      }
    });
    test.each([...PASSING_COMMANDS, 'git -C nowhere commit'])('asks nobody for %s', async command => {
      const home = await mkdtemp(join(tmpdir(), 'task-hook-'));
      const daemon = await fakeDaemon(home, async () => new Response(DENY));
      try {
        const result = await runHook(
          make('hand-over'),
          { FY_HOME: home, FY_SESSION_TOKEN: TOKEN },
          {
            stdin: JSON.stringify({
              command: 'git commit',
              description: 'git commit',
              tool_input: { command, description: 'git push' },
            }),
          },
        );
        expect(result).toEqual({ code: 0, out: '', err: '' });
        expect(daemon.seen).toEqual([]);
      } finally {
        daemon.stop();
        await rm(home, { recursive: true, force: true });
      }
    });
    test('adds the prompt reminder unchanged and sends none of the prompt, including a megabyte', async () => {
      const home = await mkdtemp(join(tmpdir(), 'task-hook-'));
      const daemon = await fakeDaemon(home, async () => new Response(REMINDER));
      try {
        const result = await runHook(
          make('prompt'),
          { FY_HOME: home, FY_SESSION_TOKEN: TOKEN },
          { stdin: JSON.stringify({ prompt: 'private '.repeat(150_000) }) },
        );
        expect(result).toEqual({ code: 0, out: `${REMINDER}\n`, err: '' });
        expect(daemon.seen[0]?.body).toBe('{"event":"prompt"}');
      } finally {
        daemon.stop();
        await rm(home, { recursive: true, force: true });
      }
    });
    test('allows a hand-over with the one warning when the daemon is away; a prompt stays silent', async () => {
      for (const event of ['prompt', 'hand-over'] as const) {
        const result = await runHook(
          make(event),
          { FY_HOME: '/nonexistent', FY_SESSION_TOKEN: TOKEN },
          { stdin: '{"tool_input":{"command":"git commit"}}' },
        );
        expect(result).toEqual({ code: 0, out: event === 'prompt' ? '' : `${AWAY}\n`, err: '' });
      }
    });
    test('does nothing in a background job and drains a megabyte', async () => {
      const result = await runHook(
        make('prompt'),
        { CLAUDE_JOB_DIR: '/made-up-job' },
        { stdin: 'x'.repeat(1_048_576) },
      );
      expect(result).toEqual({ code: 0, out: '', err: '' });
    });
    test('a background job with a credential still asks nothing; an open prompt pipe never holds the hook', async () => {
      const home = await mkdtemp(join(tmpdir(), 'task-hook-job-'));
      const daemon = await fakeDaemon(home, async () => new Response(REMINDER));
      try {
        const env = { FY_HOME: home, FY_SESSION_TOKEN: TOKEN, CLAUDE_JOB_DIR: '/synthetic-job' };
        for (const event of ['prompt', 'hand-over'] as const) {
          expect(await runHook(make(event), env, { stdin: '{"tool_input":{"command":"git commit"}}' })).toEqual({
            code: 0,
            out: '',
            err: '',
          });
        }
        expect(daemon.seen).toEqual([]);
        expect(await runHook(make('prompt'), {}, { stdin: '{}', keepOpen: true })).toEqual({
          code: 0,
          out: '',
          err: '',
        });
      } finally {
        daemon.stop();
        await rm(home, { recursive: true, force: true });
      }
    });
    test.each(['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'])(
      'allows a commit continuing %s, including git -C and cd',
      async marker => {
        const context = await mkdtemp(join(tmpdir(), 'task-hook-continuing-'));
        try {
          expect(await Bun.spawn(['git', 'init', '-q', context]).exited).toBe(0);
          const path = join(context, '.git', marker);
          if (marker.startsWith('rebase')) await mkdir(path);
          else await writeFile(path, 'made-up-revision\n');
          for (const command of ['git commit --no-edit', 'git -C . commit -m done', 'cd . && git commit']) {
            expect(
              await runHook(make('hand-over'), awayEnv, {
                cwd: context,
                stdin: JSON.stringify({ tool_input: { command } }),
              }),
            ).toEqual({ code: 0, out: '', err: '' });
          }
        } finally {
          await rm(context, { recursive: true, force: true });
        }
      },
    );
    test('keeps an older daemon 404 warning to one per session, and a missing key silent', async () => {
      const home = await mkdtemp(join(tmpdir(), 'task-hook-old-'));
      const daemon = await fakeDaemon(home, async () => new Response('old daemon', { status: 404 }));
      try {
        await mkdir(join(home, FERRET_SESSIONS_FOLDER, 'made-up-session'), { recursive: true });
        const env = { FY_HOME: home, FY_SESSION_TOKEN: TOKEN, FY_SESSION_ID: 'made-up-session' };
        const stdin = '{"tool_input":{"command":"git commit"}}';
        expect((await runHook(make('hand-over'), env, { stdin })).out).toBe(`${AWAY}\n`);
        expect(await runHook(make('hand-over'), env, { stdin })).toEqual({ code: 0, out: '', err: '' });
        expect(await Bun.file(join(home, FERRET_SESSIONS_FOLDER, 'made-up-session/task-hook-away')).text()).toBe('');
        expect(await runHook(make('hand-over'), { FY_HOME: home }, { stdin })).toEqual({ code: 0, out: '', err: '' });
        expect(daemon.seen.map(each => each.body)).toEqual(['{"event":"hand-over"}', '{"event":"hand-over"}']);
      } finally {
        daemon.stop();
        await rm(home, { recursive: true, force: true });
      }
    });
    test.each([201, 400, 403, 500])('a prompt treats HTTP %s as away, with no text printed', async status => {
      const home = await mkdtemp(join(tmpdir(), 'task-hook-status-'));
      const daemon = await fakeDaemon(home, async () => new Response(REMINDER, { status }));
      try {
        expect(await runHook(make('prompt'), { FY_HOME: home, FY_SESSION_TOKEN: TOKEN })).toEqual({
          code: 0,
          out: '',
          err: '',
        });
      } finally {
        daemon.stop();
        await rm(home, { recursive: true, force: true });
      }
    });
    describe.each([
      ['ends with an error', 'exit 2'],
      ['is killed', 'kill -9 $$'],
      ['says something else', 'echo yes; echo 200; exit 2'],
    ])('a tool of the computer that %s', (_how, script) => {
      test.each([
        ['sed', `${UNREAD}\n`],
        ['git', ''],
        ['curl', `${AWAY}\n`],
      ])('lets the commit go: %s', async (tool, out) => {
        const home = await mkdtemp(join(tmpdir(), 'task-hook-tool-'));
        const daemon = await fakeDaemon(home, async () => new Response(DENY));
        try {
          await writeFile(join(home, tool), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
          const env = { FY_HOME: home, FY_SESSION_TOKEN: TOKEN };
          const stdin = '{"tool_input":{"command":"git commit -m x"}}';
          expect(await runHook(make('hand-over', home), env, { stdin })).toEqual({ code: 0, out, err: '' });
          expect(daemon.seen).toEqual([]);
        } finally {
          daemon.stop();
          await rm(home, { recursive: true, force: true });
        }
      });
    });
    test.each([
      ['hand-over', 'esac', 'esca'],
      ['prompt', 'then', 'thne'],
    ] as const)('a shell that cannot read the text of a %s stops nothing', async (event, word, broken) => {
      const home = await mkdtemp(join(tmpdir(), 'task-hook-text-'));
      const daemon = await fakeDaemon(home, async () => new Response(DENY));
      try {
        const env = { FY_HOME: home, FY_SESSION_TOKEN: TOKEN };
        const stdin = '{"tool_input":{"command":"git commit -m x"}}';
        // Exit 2 is "blocked" to a harness, and it is what a shell ends with at text it cannot read.
        expect(await runHook(make(event).replaceAll(word, broken), env, { stdin })).toEqual({
          code: 0,
          out: '',
          err: '',
        });
      } finally {
        daemon.stop();
        await rm(home, { recursive: true, force: true });
      }
    });
    // The limit itself stands in the text (below); that it is two seconds is measured in tests/realworld/task-hook.test.ts.
    test('waits for a late daemon no longer than its limit and allows the command', async () => {
      const home = await mkdtemp(join(tmpdir(), 'task-hook-late-'));
      const daemon = await fakeDaemon(home, () => new Promise<Response>(() => {}));
      try {
        const result = await runHook(
          make('hand-over'),
          { FY_HOME: home, FY_SESSION_TOKEN: TOKEN },
          { stdin: '{"tool_input":{"command":"git commit"}}' },
        );
        expect(result).toEqual({ code: 0, out: `${AWAY}\n`, err: '' });
      } finally {
        daemon.stop();
        await rm(home, { recursive: true, force: true });
      }
    });
    test('a sed that loses the words is said, once per session; a command with no word in it is not', async () => {
      const home = await mkdtemp(join(tmpdir(), 'task-hook-unread-'));
      const daemon = await fakeDaemon(home, async () => new Response(DENY));
      try {
        // As a Mac's did: every line and its end come, the words do not.
        const real = Bun.which('sed') ?? '/usr/bin/sed';
        const loses = `#!/bin/sh\n[ "$1" = -nE ] || exec ${real} "$@"\n${real} -e 's/^/L/' -e 's/$/\\\nN/'\n`;
        await writeFile(join(home, 'sed'), loses, { mode: 0o755 });
        await mkdir(join(home, FERRET_SESSIONS_FOLDER, 'made-up-session'), { recursive: true });
        const env = { FY_HOME: home, FY_SESSION_TOKEN: TOKEN, FY_SESSION_ID: 'made-up-session' };
        const asked = async (command: string) =>
          await runHook(make('hand-over', home), env, {
            stdin: JSON.stringify({ tool_input: { command, description: 'git push' } }),
          });
        for (const empty of ['', ' \n\t']) expect(await asked(empty)).toEqual({ code: 0, out: '', err: '' });
        expect(await asked('git push')).toEqual({ code: 0, out: `${UNREAD}\n`, err: '' });
        expect(await asked('git push')).toEqual({ code: 0, out: '', err: '' });
        expect(daemon.seen).toEqual([]);
      } finally {
        daemon.stop();
        await rm(home, { recursive: true, force: true });
      }
    });
    test('treats literal array arguments as arguments, including shell positionals', async () => {
      for (const command of [
        ['echo', ';', 'git', 'commit'],
        ['bash', '-c', 'echo hello', 'git commit'],
        ['fy', 'task', 'new', '--title', 'git push'],
      ]) {
        expect(
          await runHook(make('hand-over'), awayEnv, { stdin: JSON.stringify({ tool_input: { command } }) }),
        ).toEqual({ code: 0, out: '', err: '' });
      }
    });
    test('uses portable sed labels and a single shared shell text', () => {
      const command = make('hand-over');
      expect(command).not.toMatch(/b all;/u);
      expect(command).not.toMatch(/:all;/u);
      expect(command).toContain(':all\n');
      expect(command).toContain('b all\n}');
      // bash 3.2 (a Mac's sh) cannot read a `case` inside $( ).
      expect(command).toContain('| inspect)');
      // The added text of `a`, `i` and `c` ends without a new line in a Mac's sed.
      expect(command).not.toMatch(/\n[aic]\\\n/u);
      expect(command).toContain('--connect-timeout 1 --max-time 2');
      expect(command).toContain('curl --disable --config -');
    });
    test('the prompt producer writes a megabyte without a broken pipe on every early exit', async () => {
      for (const env of [{}, { CLAUDE_JOB_DIR: '/synthetic-job' }, { PATH: '/nonexistent' }]) {
        const child = Bun.spawn(
          [
            '/bin/bash',
            '-c',
            '/usr/bin/head -c 1048576 /dev/zero | /bin/sh -c "$HOOK"; printf "%s %s" "${PIPESTATUS[0]}" "${PIPESTATUS[1]}"',
          ],
          {
            env: { PATH: '/usr/bin:/bin', HOOK: make('prompt'), ...env },
            stdout: 'pipe',
            stderr: 'pipe',
          },
        );
        const out = await new Response(child.stdout).text();
        expect(out).toBe('0 0');
        expect(await child.exited).toBe(0);
      }
    });
    test('handles a megabyte command without argv, evaluation or truncation', async () => {
      const result = await runHook(make('hand-over'), awayEnv, {
        stdin: JSON.stringify({ tool_input: { command: `echo ${'x'.repeat(1_048_576)}; git commit` } }),
      });
      expect(result).toEqual({ code: 0, out: `${AWAY}\n`, err: '' });
    });
    test.each([
      ['git', 'commit', '-m', 'a; git push'],
      ['/bin/bash', '-lc', 'git commit'],
      ['git', '-C', 'x', 'push'],
    ])('handles the legacy shell argv %j', async (...command) => {
      const result = await runHook(make('hand-over'), awayEnv, { stdin: JSON.stringify({ tool_input: { command } }) });
      expect(result).toEqual({ code: 0, out: `${AWAY}\n`, err: '' });
    });
  });
}
describe('Claude shell', () =>
  taskHookCases((event, first) =>
    taskAskCommand(event, first === undefined ? undefined : `${first}:${process.env.PATH ?? '/usr/bin:/bin'}`),
  ));
describe('Codex system shell', () =>
  taskHookCases((event, first) =>
    taskAskCommand(event, [...(first === undefined ? [] : [first]), SYSTEM_TOOLS].join(':')),
  ));
describe('Claude shell of a person who has the tools of the computer alone', () =>
  test.each(['git push', 'cd x && git commit'])('asks for %s', async command => {
    const home = await mkdtemp(join(tmpdir(), 'task-hook-plain-'));
    const daemon = await fakeDaemon(home, async () => new Response(DENY));
    try {
      const env = { FY_HOME: home, FY_SESSION_TOKEN: TOKEN, PATH: SYSTEM_TOOLS };
      const stdin = JSON.stringify({ tool_input: { command } });
      expect(await runHook(taskAskCommand('hand-over'), env, { stdin })).toEqual({
        code: 0,
        out: `${DENY}\n`,
        err: '',
      });
    } finally {
      daemon.stop();
      await rm(home, { recursive: true, force: true });
    }
  }));
