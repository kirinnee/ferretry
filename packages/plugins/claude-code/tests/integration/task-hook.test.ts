import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FERRET_SESSIONS_FOLDER, taskAskCommand } from '@ferretry/core-ferrets/contract';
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
const TOKEN = 'fys_made-up-token';
const handsOver = [
  'git commit -m done',
  'git push',
  'gh pr create --title done',
  'true; git commit',
  'true & git push',
  'true | gh pr create',
  '(git commit)',
  '{ git push; }',
  'true\ngit commit',
  'if true; then git commit; else git push; fi',
  'for x in a; do git push; done',
  'VAR=x git commit',
  '/usr/bin/git push',
  'git -C x commit',
  'git -c a=b --no-pager push',
  'git --no-optional-locks commit',
  'cd x && git commit',
  'direnv exec . git commit',
  'nix develop -c git push',
  'timeout 60 git commit',
  'nice git push',
  'nice -n 10 git commit',
  'env VAR=x git commit',
  'command git push',
  'time git commit',
  'nohup git push',
  'env timeout 60 git commit',
  'command env timeout 60 git commit',
  'git commit -m "escaped \\"quote\\""',
  'git push origin "$(touch x)"',
  'git push origin -x',
  'cat <<EOF\nwords\nEOF\ngit commit',
  'git commit -n',
];
const passes = [
  'git status',
  'git diff',
  'git log',
  'git show',
  'git merge x',
  'git rebase x',
  'git cherry-pick x',
  'git revert x',
  'git stash',
  'git tag x',
  'git commit --amend',
  'git commit --amend -m done',
  'git commit --dry-run',
  'git push --tags',
  'git push origin --delete x',
  'git push --dry-run',
  'echo "git commit"',
  "rg 'git commit'",
  'fy task new --title "git push fails"',
  'fy git commit',
  'echo git commit',
  'echo xgit commit',
  'git status git push',
  'echo "x; git commit"',
  "echo 'x\ngit push'",
  'echo "\\\"; git commit"',
  'echo "x; git commit -m hello"',
  "echo 'x; git push origin main'",
  'fy task new --title "x; git push origin main"',
  'cat <<EOF\ngit commit\nEOF',
  "cat <<'EOF'\ngit push\nEOF",
  'cat <<-EOF\n\tgit commit\n\tEOF',
  'cat <<ONE <<TWO\ngit push\nONE\ngit commit\nTWO',
  '# git commit',
  'echo ok # x; git push',
  'echo "description says git commit"',
  'git push --delete "$(touch x)"',
  'command -v git commit',
  'git -C nowhere commit',
];

// Both harnesses run the same shell contract; the Codex twin also moves PATH to the fixed system folders.
function taskHookCases(make: typeof taskAskCommand) {
  describe('a task ask through the real shell and Unix socket', () => {
    test.each(handsOver)('asks only the event word for %s', async command => {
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
    test.each(passes)('asks nobody for %s', async command => {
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
    test('limits a late daemon to two seconds and allows the command', async () => {
      const home = await mkdtemp(join(tmpdir(), 'task-hook-late-'));
      const daemon = await fakeDaemon(home, () => new Promise<Response>(() => {}));
      try {
        const start = performance.now();
        const result = await runHook(
          make('hand-over'),
          { FY_HOME: home, FY_SESSION_TOKEN: TOKEN },
          { stdin: '{"tool_input":{"command":"git commit"}}' },
        );
        expect(result).toEqual({ code: 0, out: `${AWAY}\n`, err: '' });
        expect(performance.now() - start).toBeLessThan(3_000);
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
    test('measures the reading command path', async () => {
      const elapsed: number[] = [];
      for (let n = 0; n < 50; n++) {
        const start = performance.now();
        await runHook(make('hand-over'), {}, { stdin: '{"tool_input":{"command":"cat README.md"}}' });
        elapsed.push(performance.now() - start);
      }
      elapsed.sort((a, b) => a - b);
      console.info(`task hook elapsed: median=${elapsed[25]?.toFixed(2)}ms p95=${elapsed[47]?.toFixed(2)}ms`);
      // Keep the measured number visible; process startup on a loaded host or macOS can dominate the local look.
      expect(elapsed[25]).toBeLessThan(200);
    });
  });
}
describe('Claude shell', () => taskHookCases(taskAskCommand));
describe('Codex system shell', () =>
  taskHookCases(event => taskAskCommand(event, '/usr/bin:/bin:/run/current-system/sw/bin')));
