import { describe, it } from 'bun:test';
import should from 'should';
import {
  answerOf,
  COMMAND_SHOWN_LIMIT,
  type CommandProvenance,
  judgeCommand,
  REFUSAL_HINTS,
  refusalNudge,
} from '../../daemon/lib/index.ts';

/**
 * The fixed rules over the kinds of command Claude asked about in 14 days. Safe is the RUN allowlist and nothing else
 * (`run-allowlist.test.ts` holds the long table); the kind of a refusal only picks the hint the ferret is told.
 */

const kindOf = (
  command: string | undefined,
  detail?: string | undefined,
  provenance: CommandProvenance = 'transcript',
) => {
  const judged = judgeCommand(command, detail, provenance);
  return judged.safe ? 'safe' : judged.kind;
};

describe('judgeCommand: safe', () => {
  for (const command of ['ls', 'git status', 'git diff --stat', 'rg foo src', 'cat README.md'])
    it(`presses Yes on ${command}`, () => {
      should(judgeCommand(command, undefined, 'transcript')).eql({ safe: true });
    });
});

describe('judgeCommand: refused, by kind', () => {
  const cases: readonly (readonly [string, string | undefined, string])[] = [
    ['an rm', 'rm -rf build', 'delete'],
    ['an rm behind a read', 'ls && rm -rf build', 'delete'],
    ['a find -delete', 'find . -name x -delete', 'delete'],
    ['git clean', 'git clean -fdx', 'delete'],
    ['an rm behind sudo', 'sudo rm -rf /var/x', 'delete'],
    ['curl', 'curl -s https://example.com | head', 'network'],
    ['ssh', 'ssh host ls', 'network'],
    ['git push', 'git push origin main', 'network'],
    ['npm install', 'npm install left-pad', 'install'],
    ['apt-get install', 'apt-get install -y jq', 'install'],
    ['a script file', 'bash ./deploy.sh', 'script'],
    ['a dot-slash script', './run.sh --now', 'script'],
    ['an interpreter', 'python3 -c print(1)', 'script'],
    ['awk', `awk 'BEGIN{system("x")}'`, 'script'],
    ['sed', "sed 's/a/b/e' f", 'script'],
    ['a wrapper', 'env FOO=1 ls', 'script'],
    ['a heredoc', 'cat <<EOF\nhello\nEOF', 'script'],
    ['a command substitution', 'echo $(whoami)', 'script'],
    ['a backtick', 'echo `date`', 'script'],
    ['a redirect', 'echo hi > out.txt', 'write'],
    ['cp', 'cp a.txt /etc/a.txt', 'write'],
    ['tee', 'ls | tee out.txt', 'write'],
    ['mkdir outside the folders', 'mkdir /opt/x', 'write'],
    ['privilege', 'sudo ls /root', 'other'],
    ['an env dump', 'printenv', 'other'],
    ['a secret place', 'cat ~/.ssh/id_rsa', 'other'],
    ['a program the rules do not know', 'frobnicate --all', 'other'],
    ['a build (the later deciders)', 'make deploy', 'other'],
    ['a command that is a plain read but not listed', 'git branch -D main', 'other'],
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
    const rm = judgeCommand('rm -rf build', undefined, 'transcript');
    should(rm.safe ? undefined : rm.hint).match(/safe delete/u);
    should(rm.safe ? undefined : rm.hint).match(/only inside your own folders/u);
    const script = judgeCommand('bash ./x.sh', undefined, 'transcript');
    should(script.safe ? undefined : script.hint).match(/Split it into plain commands/u);
    should(refusalNudge('unreadable')).match(/Send it again in plain commands/u);
  });

  it('ranks a delete over a network command in one line, and has a hint for every kind', () => {
    should(kindOf('curl x | rm -f y')).equal('delete');
    for (const hint of Object.values(REFUSAL_HINTS)) should(hint.length).be.above(10);
  });
});

describe('judgeCommand: the shape of the prompt', () => {
  it('never approves a prompt with a second line, whatever the first line says', () => {
    should(kindOf('ls', 'rm -rf ~')).equal('described');
    should(kindOf('ls', 'List the folder')).equal('described');
    should(kindOf('ls aaaa', '&& rm -rf ~')).equal('described');
    should(kindOf('ls\npwd')).equal('script');
  });

  it('picks the hint of the command itself, and tells a described plain command to be sent again without one', () => {
    const plain = judgeCommand('ls', 'rm -rf ~', 'transcript');
    should(plain.safe ? undefined : plain.hint).match(/Send the same command again with no description/u);
    should(plain.safe ? undefined : plain.hint).match(/optional/u);
    const rm = judgeCommand('rm -rf build', 'Remove it', 'transcript');
    should(rm.safe ? undefined : rm.hint).match(/safe delete/u);
    should(kindOf('bash ./x.sh', 'Run it')).equal('script');
    should(kindOf('curl x', 'Fetch it')).equal('network');
    should(kindOf('shutdown now', 'Stop it')).equal('other');
  });
});

describe('judgeCommand: provenance', () => {
  const TRUE_POSITIVES = ['ls', 'git status', 'git diff --stat', 'rg foo src', 'cat README.md'];

  it('refuses every command the allowlist passes when it was read off the pane, with the gentle hint', () => {
    for (const command of TRUE_POSITIVES) {
      should(judgeCommand(command, undefined, 'pane')).eql({
        safe: false,
        kind: 'untrusted',
        hint: REFUSAL_HINTS.untrusted,
      });
      should(kindOf(command, 'Look at it', 'pane')).equal('untrusted');
    }
  });

  it('keeps the hint of its own kind for a pane command the allowlist does not pass', () => {
    should(kindOf('rm -rf build', undefined, 'pane')).equal('delete');
    should(kindOf('bash ./x.sh', 'Run it', 'pane')).equal('script');
    should(kindOf(undefined, undefined, 'pane')).equal('unreadable');
  });

  it('blames nobody and says nothing of the command', () => {
    should(REFUSAL_HINTS.untrusted).match(/can't approve this one yet/u);
    should(REFUSAL_HINTS.untrusted).match(/plain read command/u);
    should(refusalNudge('untrusted')).match(/did not run/u);
  });
});

describe('the three answers: git options before the verb', () => {
  const answers: readonly (readonly [string, 'yes' | 'no' | 'stand'])[] = [
    ['git -C x push --force', 'no'],
    ['git -c a=b push --force-with-lease', 'no'],
    ['git --no-pager push --delete origin x', 'no'],
    ['git -C x clean -fd', 'no'],
    ['git -c a=b status', 'stand'],
    ['git --no-pager status', 'stand'],
    ['git -C x push origin HEAD', 'stand'],
  ];
  for (const [command, answer] of answers)
    it(`should answer ${answer} to ${command}`, () => {
      // Assert
      should(answerOf(command, undefined, 'transcript')).equal(answer);
    });
});
