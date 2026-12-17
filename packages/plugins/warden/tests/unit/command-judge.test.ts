import { describe, it } from 'bun:test';
import should from 'should';
import { COMMAND_SHOWN_LIMIT, judgeCommand, REFUSAL_HINTS, refusalNudge } from '../../daemon/lib/index.ts';

/**
 * The fixed rules over the kinds of command Claude asked about in 14 days: a delete, a script nobody could read, a plain
 * read-only command, a network or install command, and a write. Unknown is NEVER safe.
 */

const kindOf = (command: string | undefined) => {
  const judged = judgeCommand(command);
  return judged.safe ? 'safe' : judged.kind;
};

describe('judgeCommand: safe', () => {
  for (const command of [
    'ls -la',
    'cat package.json',
    'git status',
    'git diff HEAD~1 -- src',
    'rg -n "TODO" src | head -20',
    'cd packages/cli && ls',
    'FOO=1 grep -r foo .',
    'wc -l README.md',
    'git log --oneline -5',
  ])
    it(`presses Yes on ${command}`, () => {
      should(judgeCommand(command)).eql({ safe: true });
    });
});

describe('judgeCommand: refused, by kind', () => {
  const cases: readonly (readonly [string, string | undefined, string])[] = [
    ['an rm', 'rm -rf build', 'delete'],
    ['an rm behind a read', 'ls && rm -rf build', 'delete'],
    ['a find -delete', 'find . -name "*.tmp" -delete', 'delete'],
    ['git clean', 'git clean -fdx', 'delete'],
    ['git rm', 'git rm -r old', 'delete'],
    ['an rm behind sudo', 'sudo rm -rf /var/x', 'delete'],
    ['curl', 'curl -s https://example.com | head', 'network'],
    ['ssh', 'ssh host ls', 'network'],
    ['git push', 'git push origin main', 'network'],
    ['npm install', 'npm install left-pad', 'install'],
    ['apt-get install', 'apt-get install -y jq', 'install'],
    ['pip install', 'pip install requests', 'install'],
    ['a script file', 'bash ./deploy.sh', 'script'],
    ['a dot-slash script', './run.sh --now', 'script'],
    ['an interpreter', 'python3 -c "print(1)"', 'script'],
    ['a heredoc', 'cat <<EOF\nhello\nEOF', 'script'],
    ['a command substitution', 'echo $(whoami)', 'script'],
    ['a backtick', 'echo `date`', 'script'],
    ['a redirect', 'echo hi > out.txt', 'write'],
    ['cp', 'cp a.txt /etc/a.txt', 'write'],
    ['mv', 'mv a b', 'write'],
    ['tee', 'ls | tee out.txt', 'write'],
    ['sed -i', 'sed -i s/a/b/ file.txt', 'write'],
    ['mkdir outside the folders', 'mkdir /opt/x', 'write'],
    ['privilege', 'sudo ls /root', 'other'],
    ['an env dump', 'printenv', 'other'],
    ['a secret place', 'cat ~/.ssh/id_rsa', 'other'],
    ['a credentials word', 'cat aws-credentials.json', 'other'],
    ['a program the rules do not know', 'frobnicate --all', 'other'],
    ['a build (the later deciders)', 'make deploy', 'other'],
    ['a test run', 'cargo test', 'other'],
    ['nothing at all', undefined, 'unreadable'],
    ['an empty command', '   ', 'unreadable'],
    ['a command that was cut', `echo ${'a'.repeat(COMMAND_SHOWN_LIMIT)}`, 'unreadable'],
    ['a command ending in the clip mark', 'ls some/long/pa…', 'unreadable'],
  ];
  for (const [name, command, kind] of cases)
    it(`refuses ${name} as ${kind}`, () => {
      should(kindOf(command)).equal(kind);
    });

  it('tells a delete about the safe delete and a script to split it', () => {
    const rm = judgeCommand('rm -rf build');
    should(rm.safe ? undefined : rm.hint).match(/safe delete/u);
    should(rm.safe ? undefined : rm.hint).match(/only inside your own folders/u);
    const script = judgeCommand('bash ./x.sh');
    should(script.safe ? undefined : script.hint).match(/Split it into plain commands/u);
    should(refusalNudge('unreadable')).match(/Send it again in plain commands/u);
  });

  it('ranks a delete over a network command in one line, and has a hint for every kind', () => {
    should(kindOf('curl x | rm -f y')).equal('delete');
    for (const hint of Object.values(REFUSAL_HINTS)) should(hint.length).be.above(10);
  });

  it('judges a wrapper and its own flags by the program behind them', () => {
    should(kindOf('nohup rm -rf x')).equal('delete');
    should(kindOf('time ls')).equal('safe');
    should(kindOf('&&')).equal('other');
  });
});

describe('judgeCommand: several lines', () => {
  it('is never read as one plain command', () => {
    should(kindOf('ls\npwd')).equal('script');
    should(kindOf('ls\nrm -rf x')).equal('delete');
  });
});
