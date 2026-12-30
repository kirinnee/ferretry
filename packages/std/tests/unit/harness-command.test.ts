import { describe, it } from 'bun:test';
import should from 'should';
import { claudeCommandUnderWay, claudeToolShellPayload, commandLabel } from '../../src/harness-command.ts';
import { isJobAttachCommand, startedJob } from '../../src/harness-process.ts';

/** The wrapper strings are the REAL ones the two harnesses spawn (Claude Code 2.1.317, Codex `bash -lc`). */

const CLAUDE_WRAPPER = (command: string, suffix = ' < /dev/null'): string =>
  `/usr/bin/zsh -c source /home/kirin/.claude/shell-snapshots/snapshot-zsh-1761700000-ab12cd.sh 2>/dev/null || true && setopt NO_EXTENDED_GLOB 2>/dev/null || true && eval '${command}'${suffix} && pwd -P >| /tmp/claude-d9b0-cwd`;

describe('commandLabel', () => {
  it('should recover the command from Claude’s real zsh wrapper, un-quoting its single quotes', () => {
    // Arrange — `echo 'hi'` as the agent wrote it, spelled `'"'"'` inside the single-quoted eval.
    const argv = CLAUDE_WRAPPER(`for i in $(seq 1 3); do echo '"'"'hi'"'"'; done`);

    // Act
    const label = commandLabel(argv);

    // Assert
    should(label).equal("for i in $(seq 1 3); do echo 'hi'; done");
  });

  it('should recover the command when the wrapper carries no `< /dev/null`', () => {
    // Arrange
    const argv = CLAUDE_WRAPPER('bun test', '');

    // Act
    const label = commandLabel(argv);

    // Assert
    should(label).equal('bun test');
  });

  it("should un-quote the `'\\''` spelling of an embedded single quote too", () => {
    // Arrange
    const argv = CLAUDE_WRAPPER("echo '\\''x'\\''");

    // Act
    const label = commandLabel(argv);

    // Assert
    should(label).equal("echo 'x'");
  });

  it('should recover a multi-line command whole', () => {
    // Arrange
    const argv = CLAUDE_WRAPPER('cd /repo\nbun test\n');

    // Act
    const label = commandLabel(argv);

    // Assert
    should(label).equal('cd /repo\nbun test');
  });

  it('should give no label for a wrapper whose command is empty', () => {
    // Arrange
    const argv = CLAUDE_WRAPPER('   ');

    // Act
    const label = commandLabel(argv);

    // Assert
    should(label).be.undefined();
  });

  it('should recover the script from Codex’s `bash -lc`', () => {
    // Arrange
    const argv = 'bash -lc bun test';

    // Act
    const label = commandLabel(argv);

    // Assert
    should(label).equal('bun test');
  });

  it('should read a path-qualified or login-prefixed shell as the same wrapper', () => {
    // Arrange / Act
    const labels = ['/bin/bash -lc ls -la', '-zsh -c make build', 'sh -c echo hi'].map(commandLabel);

    // Assert
    should(labels).deepEqual(['ls -la', 'make build', 'echo hi']);
  });

  it('should give no label for a plain argv, a shell with no `-c`, or an empty script', () => {
    // Arrange / Act
    const labels = ['sleep 30', 'bun run dev --port 3000', 'bash script.sh', 'bash -c ', 'node -e console.log(1)'].map(
      commandLabel,
    );

    // Assert
    should(labels).deepEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});

/** Claude Code 2.1.317's Bash tool shell, character for character; only the snapshot name and payload vary. */
const REAL_WRAPPER = (payload: string, tail = ' < /dev/null && pwd -P >| /tmp/claude-99ff-cwd'): string =>
  "/usr/bin/zsh -c source /home/kirin/.ferretry/fleet/homes/h1/shell-snapshots/snapshot-zsh-1763000000-ab12cd.sh 2>/dev/null || true && setopt NO_EXTENDED_GLOB NO_BARE_GLOB_QUAL 2>/dev/null || true && { \\builtin unalias -- 'which'; \\builtin unset -f -- 'which'; } >/dev/null 2>&1 || true && { \\builtin unalias -- 'unsetenv'; \\builtin unset -f -- 'unsetenv'; } >/dev/null 2>&1 || true && eval '" +
  payload +
  "'" +
  tail;

describe('claudeToolShellPayload', () => {
  it('should recover the payload from the exact real wrapper', () => {
    should(claudeToolShellPayload(REAL_WRAPPER('ls -la'))).equal('ls -la');
  });

  it('should un-quote an embedded single quote and keep the payload’s own redirects', () => {
    should(claudeToolShellPayload(REAL_WRAPPER(`echo '"'"'x'"'"' > out.txt`))).equal("echo 'x' > out.txt");
  });

  it('should accept a wrapper with no `< /dev/null`', () => {
    should(claudeToolShellPayload(REAL_WRAPPER('bun test', ' && pwd -P >| /tmp/claude-99ff-cwd'))).equal('bun test');
  });

  it('should refuse a wrapper that does not match to the character', () => {
    const cases = [
      REAL_WRAPPER('ls', ' < /dev/null && pwd -P >| /tmp/claude-99ff-cwd; rm -rf x'),
      REAL_WRAPPER('ls', ' < /dev/null && rm -rf x && pwd -P >| /tmp/claude-99ff-cwd'),
      REAL_WRAPPER('ls', ' < /dev/null'),
      REAL_WRAPPER('ls').replace('source /home', 'source $(evil) /home'),
      REAL_WRAPPER('ls').replace('2>/dev/null || true &&', '2>/dev/null || true; rm x &&'),
      REAL_WRAPPER('ls').replace("'which'; ", "'which'; rm x; "),
      REAL_WRAPPER("a'; rm -rf /; echo '"),
      `timeout 5 ${REAL_WRAPPER('ls')}`,
      "zsh -c eval 'ls' < /dev/null && pwd -P >| /tmp/claude-99ff-cwd",
      REAL_WRAPPER('   '),
    ];
    should(cases.map(claudeToolShellPayload)).deepEqual(cases.map(() => undefined));
  });
});

describe('claudeCommandUnderWay', () => {
  const shell = (
    name: string,
    between: string,
    command: string,
    tail = ' < /dev/null && pwd -P >| /tmp/claude-99ff-cwd',
  ) =>
    `/usr/bin/${name} -c source /home/user/.claude/shell-snapshots/snapshot-${name}-ab12cd.sh 2>/dev/null || true${between} && eval '${command}'${tail}`;

  it('should read the command in zsh and in bash, whatever stands before it', () => {
    const before = [
      '',
      " && A='1'\n. '/home/user/env.sh'\n: && \\builtin setopt NO_EQUALS 2>/dev/null || true && { 'eval' 'x' || :; }",
    ];
    for (const name of ['zsh', 'bash'])
      for (const between of before) {
        should(claudeCommandUnderWay(shell(name, between, `a && eval '"'"'b'"'"'`))).equal("a && eval 'b'");
        should(claudeCommandUnderWay(shell(name, between, 'ls', ' && pwd -P >| /tmp/claude-99ff-cwd'))).equal('ls');
      }
    should(claudeCommandUnderWay(REAL_WRAPPER('ls -la'))).equal('ls -la');
  });

  it('should say nothing of a shell that does more behind the command, or is not Claude’s', () => {
    const cases = [
      shell('zsh', '', 'ls', ' < /dev/null && pwd -P >| /tmp/claude-99ff-cwd; rm -rf x'),
      shell('zsh', '', 'ls', ' < /dev/null && rm -rf x && pwd -P >| /tmp/claude-99ff-cwd'),
      shell('zsh', '', "a'; rm -rf /; echo 'b", ' < /dev/null'),
      shell('zsh', '', '   '),
      `timeout 5 ${shell('zsh', '', 'ls')}`,
      "zsh -c eval 'ls' < /dev/null && pwd -P >| /tmp/claude-99ff-cwd",
    ];
    should(cases.map(claudeCommandUnderWay)).deepEqual(cases.map(() => undefined));
  });
});

describe('startedJob', () => {
  it('should answer the same for a call as it was typed and for the process it became', () => {
    for (const [typed, process, job] of [
      ["fy job run --name 'a' -- 'cd /w && make'", 'bun /w/fy.ts job run --name a -- cd /w && make', 'a'],
      ['fy job run --name=a -s me -- make', 'fy job run --name a -s me -- make', 'a'],
      ["fy job run -- 'make  --name b'", 'fy job run -- make  --name b', '-- make--nameb'],
    ] as const)
      should([typed, process].map(words => startedJob(words, 'fy'))).deepEqual([job, job]);
  });

  it('should answer nothing for a call that starts no job', () => {
    for (const words of ['fy job attach a', 'fy job ls', 'echo fy job run --name a -- make', 'make'])
      should(startedJob(words, 'fy')).be.undefined();
  });
});

describe('isJobAttachCommand', () => {
  it('should match `<binary> job attach|run`, however the binary was spelled, and nothing else', () => {
    should(isJobAttachCommand('fy job attach abc', 'fy')).be.true();
    should(isJobAttachCommand('/nix/store/x/bin/fy job run -- make', 'fy')).be.true();
    should(isJobAttachCommand('bun /w/fy.ts job attach abc', 'fy')).be.true();
    should(isJobAttachCommand('sleep 299', 'fy')).be.false();
    should(isJobAttachCommand('fy job list', 'fy')).be.false();
    should(isJobAttachCommand('fy mcp serve', 'fy')).be.false();
    should(isJobAttachCommand('./mystery job attach abc', 'fy')).be.false();
    should(isJobAttachCommand('echo fy job attach abc', 'fy')).be.false();
    should(isJobAttachCommand('fy job attach abc', 'fyx')).be.false();
  });
});
