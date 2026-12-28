import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { taskAskCommand } from '../../daemon/lib/task-hook.ts';
import { fakeDaemon, runHook } from '../support/task-hook.ts';

const DENY = '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Triage the task first."}}';
const REMINDER = '{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"Triage the wish before work."}}';
const AWAY = '{"systemMessage":"Ferretry did not answer, so this went through without a look at its task."}';
const TOKEN = 'fys_made-up-token';
const handsOver = [
  'git commit -m done', 'git push', 'gh pr create --title done',
  'true; git commit', 'true & git push', 'true | gh pr create', '(git commit)', '{ git push; }',
  'true\ngit commit', 'if true; then git commit; else git push; fi', 'for x in a; do git push; done',
  'VAR=x git commit', '/usr/bin/git push', 'git -C x commit', 'git -c a=b --no-pager push',
  'git --git-dir x --work-tree y commit', 'cd x && git commit',
  'direnv exec . git commit', 'nix develop -c git push', 'timeout 60 git commit',
  'nice git push', 'nice -n 10 git commit', 'env VAR=x git commit', 'command git push',
  'time git commit', 'nohup git push', 'env timeout 60 git commit',
  'git commit -m "escaped \\"quote\\""', 'git push origin "$(touch x)"', 'git push origin -x',
  'cat <<EOF\nwords\nEOF\ngit commit', 'git commit -n',
];
const passes = [
  'git status', 'git diff', 'git log', 'git show', 'git merge x', 'git rebase x',
  'git cherry-pick x', 'git revert x', 'git stash', 'git tag x',
  'git commit --amend', 'git commit --amend -m done', 'git commit --dry-run',
  'git push --tags', 'git push origin --delete x', 'git push --dry-run',
  'echo "git commit"', "rg 'git commit'", 'fy task new --title "git push fails"',
  'fy git commit', 'echo git commit', 'echo xgit commit', 'git status git push',
  'echo "x; git commit"', "echo 'x\ngit push'", 'echo "\\\"; git commit"',
  'cat <<EOF\ngit commit\nEOF', "cat <<'EOF'\ngit push\nEOF", 'cat <<-EOF\n\tgit commit\n\tEOF',
  'cat <<ONE <<TWO\ngit push\nONE\ngit commit\nTWO', '# git commit', 'echo ok # x; git push',
  'echo "description says git commit"', 'git push --delete "$(touch x)"',
];

// Both harnesses run the same shell contract; the Codex twin also moves PATH to the fixed system folders.
export function taskHookCases(make: typeof taskAskCommand) {
  describe('a task ask through the real shell and Unix socket', () => {
    test.each(handsOver)('asks only the event word for %s', async command => {
      const home = await mkdtemp(join(tmpdir(), 'task-hook-'));
      const daemon = await fakeDaemon(home, async () => new Response(DENY));
      try {
        const result = await runHook(make('hand-over'), { FY_HOME: home, FY_SESSION_TOKEN: TOKEN }, {
          stdin: JSON.stringify({ description: 'anything', tool_input: { command, description: 'private' }, command: 'git status' }),
        });
        expect(result).toEqual({ code: 0, out: `${DENY}\n`, err: '' });
        expect(daemon.seen).toEqual([{ method: 'POST', path: '/v1/ferrets/hook-ask', authorization: `Bearer ${TOKEN}`, body: '{"event":"hand-over"}' }]);
      } finally { daemon.stop(); await rm(home, { recursive: true, force: true }); }
    });
    test.each(passes)('asks nobody for %s', async command => {
      const home = await mkdtemp(join(tmpdir(), 'task-hook-'));
      const daemon = await fakeDaemon(home, async () => new Response(DENY));
      try {
        const result = await runHook(make('hand-over'), { FY_HOME: home, FY_SESSION_TOKEN: TOKEN }, {
          stdin: JSON.stringify({ command: 'git commit', description: 'git commit', tool_input: { command, description: 'git push' } }),
        });
        expect(result).toEqual({ code: 0, out: '', err: '' });
        expect(daemon.seen).toEqual([]);
      } finally { daemon.stop(); await rm(home, { recursive: true, force: true }); }
    });
    test('adds the prompt reminder unchanged and sends none of the prompt, including a megabyte', async () => {
      const home = await mkdtemp(join(tmpdir(), 'task-hook-'));
      const daemon = await fakeDaemon(home, async () => new Response(REMINDER));
      try {
        const result = await runHook(make('prompt'), { FY_HOME: home, FY_SESSION_TOKEN: TOKEN }, { stdin: JSON.stringify({ prompt: 'private '.repeat(150_000) }) });
        expect(result).toEqual({ code: 0, out: `${REMINDER}\n`, err: '' });
        expect(daemon.seen[0]?.body).toBe('{"event":"prompt"}');
      } finally { daemon.stop(); await rm(home, { recursive: true, force: true }); }
    });
    test('allows a hand-over with the one warning when the daemon is away; a prompt stays silent', async () => {
      for (const event of ['prompt', 'hand-over'] as const) {
        const result = await runHook(make(event), { FY_HOME: '/nonexistent', FY_SESSION_TOKEN: TOKEN }, { stdin: '{"tool_input":{"command":"git commit"}}' });
        expect(result).toEqual({ code: 0, out: event === 'prompt' ? '' : `${AWAY}\n`, err: '' });
      }
    });
    test('does nothing in a background job and drains a megabyte', async () => {
      const result = await runHook(make('prompt'), { CLAUDE_JOB_DIR: '/made-up-job' }, { stdin: 'x'.repeat(1_048_576) });
      expect(result).toEqual({ code: 0, out: '', err: '' });
    });
    test('handles a megabyte command without argv, evaluation or truncation', async () => {
      const result = await runHook(make('hand-over'), {}, { stdin: JSON.stringify({ tool_input: { command: `echo ${'x'.repeat(1_048_576)}; git commit` } }) });
      expect(result).toEqual({ code: 0, out: `${AWAY}\n`, err: '' });
    });
    test.each([['git', 'commit', '-m', 'a; git push'], ['/bin/bash', '-lc', 'git commit'], ['git', '-C', 'x', 'push']])('handles the legacy shell argv %j', async (...command) => {
      const result = await runHook(make('hand-over'), {}, { stdin: JSON.stringify({ tool_input: { command } }) });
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
      expect(elapsed[25]).toBeLessThan(15);
    });
  });
}
taskHookCases(event => taskAskCommand(event, '/usr/bin:/bin:/run/current-system/sw/bin'));
