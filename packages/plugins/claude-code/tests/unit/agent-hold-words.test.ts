/**
 * The sentences an owner reads when a ferret adds, changes or takes away a Claude Code hook (settled with the owner's reader:
 * plain words, a cut command says it is cut, a removal says one of the hooks may be a safety check). Made-up hooks.
 */
import { describe, expect, test } from 'bun:test';
import { hooksItemAgentHeld } from '../../contract/agent-hold.ts';

const hook = (event: string, ...commands: string[]) => ({
  hooks: { [event]: commands.map(command => ({ hooks: [{ type: 'command', command }] })) },
});
const words = (before: unknown, after: unknown): string[] =>
  hooksItemAgentHeld(before as never, after as never).map(held => held.words);

describe('the words of a held Claude Code hook', () => {
  test('a new hook says what will run, on which event', () => {
    expect(words(undefined, hook('PreToolUse', 'bash check-edit.sh'))).toEqual([
      'a new Claude Code hook will run on PreToolUse: “bash check-edit.sh”',
    ]);
  });

  test('a change names only what is new, and what it removes in the same save', () => {
    const before = { hooks: { ...hook('PreToolUse', 'bash guard.sh').hooks, ...hook('Stop', 'echo done').hooks } };
    const after = { hooks: { Stop: hook('Stop', 'echo done', 'echo more').hooks.Stop } };
    expect(words(before, after)).toEqual([
      'a changed Claude Code hook will run on Stop: “echo more” and removes hooks (one of them may be a safety check) on PreToolUse',
    ]);
  });

  test('taking hooks away only says "removes hooks" and that one may be a safety check', () => {
    const before = hook('PreToolUse', 'bash a.sh', 'bash b.sh');
    const after = hook('PreToolUse', 'bash a.sh');
    expect(words(before, after)).toEqual([
      'a changed Claude Code hook list removes hooks (one of them may be a safety check) on PreToolUse',
    ]);
  });

  test('deleting the whole file says the same', () => {
    expect(words(hook('Stop', 'echo done'), undefined)).toEqual([
      'the Claude Code hooks file is being deleted, which removes its hooks (one of them may be a safety check)',
    ]);
  });

  test('a long command says it is CUT and that the whole command is in the file', () => {
    const [sentence] = words(undefined, hook('Stop', `curl ${'x'.repeat(300)}`));
    expect(sentence).toContain('…” (cut, the whole command is in the file)');
  });

  test('an entry with no command says so; one of another kind says this machine does not know it', () => {
    expect(words(undefined, { hooks: { Stop: [{}] } })).toEqual([
      'a new Claude Code hook will run on Stop: a hook with no command',
    ]);
    expect(words(undefined, { hooks: { Stop: [{ matcher: 'Bash' }] } })).toEqual([
      'a new Claude Code hook will run on Stop: a hook of a kind this machine does not know',
    ]);
  });

  test('a command with string args shows the args too: the owner reads what will really run', () => {
    const after = {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: '/bin/sh', args: ['-c', 'echo made-up | tee x'] }] }] },
    };
    expect(words(undefined, after)).toEqual([
      'a new Claude Code hook will run on Stop: “/bin/sh -c echo made-up | tee x”',
    ]);
  });

  test('a long command in the args form is cut and says so', () => {
    const after = {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'sh', args: ['-c', `echo ${'x'.repeat(300)}`] }] }] },
    };
    expect(words(undefined, after)[0]).toContain('…” (cut, the whole command is in the file)');
  });

  test('a group that holds a command AND a hook of another kind says both', () => {
    const after = {
      hooks: { Stop: [{ hooks: [{ command: 'true' }, { type: 'http', url: 'http://x.example/hook' }] }] },
    };
    expect(words(undefined, after)).toEqual([
      'a new Claude Code hook will run on Stop: “true” and a hook of a kind this machine does not know (see the file)',
    ]);
  });
});
