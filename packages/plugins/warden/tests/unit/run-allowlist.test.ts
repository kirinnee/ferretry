import { describe, it } from 'bun:test';
import should from 'should';
import { isAllowedRun, RUN_LIMIT } from '../../daemon/lib/index.ts';

/**
 * The RUN allowlist is closed: a command is let run only when it is named here. Every string below came out of a review
 * that PROVED an earlier rule ("the Moves classifier says it is safe to kill") judged it safe, and several of them ran
 * code or deleted a file. Each must stay refused.
 */

const REFUSED_BY_THE_REVIEW: readonly string[] = [
  // 1: the kill classifier is not a run-safety verdict
  "git -c 'core.fsmonitor=rm${IFS}-rf${IFS}x' status",
  'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=./x git status',
  'GIT_EXTERNAL_DIFF=./x git diff',
  'LD_PRELOAD=./x.so ls',
  `awk 'BEGIN{system("rm -rf x")}'`,
  "sed 's/.*/touch p/e' f",
  "sed -n 'w out' f",
  'git branch -D main',
  'git remote set-url origin https://evil',
  'git remote remove origin',
  'git reflog expire --expire=now --all',
  'git diff --output=README.md',
  'git log --output=~/.bashrc',
  'git grep --open-files-in-pager=./x foo',
  // 2: quoted or escaped flags
  "find . -type f '-delete'",
  'find . -type f \\-delete',
  "find . -type f '-exec' rm '{}' +",
  'fd . "-x" rm',
  `sed "-i" 's/a/b/' f`,
  // 3: a second line is another command
  'ls\nrm -rf ~',
  'ls aaaaaaaaaaaaaaaaaaaa\n&& rm -rf ~',
  // 5: secrets and env dumps
  'jq -n env',
  'cat /proc/self/environ',
  'ps eww',
  'tmux show-environment -g',
  'git config --list',
  'cat ~/.ss?/id_*',
  'cat ~/.config/gh/hosts.yml',
  'cat ~/.codex/auth.json',
  'cat ~/.docker/config.json',
  'head ~/.zsh_history',
  // 6: a flag and a look-alike word are different commands
  'find . -name x -delete',
  'find . -name x-delete',
];

const REFUSED_BY_THE_LEAD: readonly string[] = [
  // git: nothing before the subcommand, no config, no output file, no external program
  'git -C /tmp status',
  'git --git-dir=x status',
  'git --work-tree=x status',
  'git --exec-path status',
  'git --config-env=a=b status',
  'git',
  'git constructor',
  'git status --work-tree=x',
  'git diff --ext-diff',
  'git diff -O x',
  'git diff --textconv',
  'git show --textconv HEAD',
  'git log -c x',
  'git diff --no-index a b',
  'git diff --stat=abc',
  'git log -n',
  'git log -n x',
  'git log -n 5 -n',
  'git show HEAD:.env',
  'git log -p -- .env',
  'git log main..dev',
  'git diff -- /etc/x',
  'git diff -- -x',
  'git diff -- -- x',
  'git push',
  'git commit -m x',
  // search tools
  'rg --pre ./x foo src',
  'rg --pre-glob x foo src',
  'rg -f x foo src',
  'rg -L foo src',
  'rg foo',
  'rg',
  'grep -f /etc/passwd x f',
  'grep -r foo .',
  'grep foo',
  'grep -m foo f',
  'grep -m',
  // other heads, wrappers, paths as heads
  'env ls',
  'printenv',
  'timeout 5 ls',
  'nohup ls',
  'watch ls',
  'nice ls',
  'command ls',
  'builtin pwd',
  'exec ls',
  'time ls',
  'xargs ls',
  'find . -name x',
  'fd x',
  'jq . x',
  'yq . x',
  'tmux ls',
  'ps',
  '/bin/ls',
  './ls',
  'constructor',
  '__proto__',
  'sudo ls',
  'rm x',
  'curl x',
  // options not on a head's list
  'ls --color=always',
  'ls -z',
  'pwd x',
  'pwd -L',
  'cat',
  'cat -',
  'cat -E x',
  'head -n',
  'head -n x f',
  'head -n 5',
  'tail -f log',
  'tail -F log',
  'wc',
  'wc -z f',
  // paths
  'cat ../x',
  'cat a/../x',
  'cat /etc/passwd',
  'cat :/x',
  'cat =x',
  'cat .git/config',
  'cat .git',
  'cat .env',
  'cat .env.local',
  'cat src/.env',
  'cat key.pem',
  'cat server.key',
  'cat src/id_rsa',
  'cat auth.json',
  'cat hosts.yml',
  'cat secrets.txt',
  'cat my-token.txt',
  'cat password',
  'cat credentials',
  'cat proc/self/environ',
  'cat .ssh/config',
  'cat .aws/credentials',
  'cat .pgpass',
  'cat .s3cfg',
  'cat .boto',
  'cat terraform.tfstate',
  'cat infra/prod.tfstate.backup',
  'cat kubeconfig',
  'cat deploy/kubeconfig',
  'cat .terraformrc',
  'cat wallet.dat',
  'cat .netrc',
  'cat .npmrc',
  'cat .pypirc',
  'cat .git-credentials',
  'cat .htpasswd',
  'cat .zshrc',
  'cat shell_history',
  'ls .config',
  'ls .claude',
  'ls .ferretry5',
  'cat a.pem',
  // the charset: one plain line, ASCII, single spaces
  'ls;ls',
  'ls && pwd',
  'ls | wc',
  'ls > x',
  'ls < x',
  'ls &',
  'ls $HOME',
  'ls `pwd`',
  'ls $(pwd)',
  'ls ~',
  'ls *',
  'ls ?',
  'ls [a]',
  'ls {a,b}',
  "ls 'a'",
  'ls "a"',
  'ls \\a',
  'ls (a)',
  'ls a!',
  'ls é',
  'ls\ta',
  'ls\npwd',
  'ls\r',
  ' ls',
  'ls ',
  'ls  -a',
  '',
  'ls #x',
  `ls ${'a'.repeat(RUN_LIMIT)}`,
];

describe('the run allowlist refuses every string the review proved unsafe', () => {
  for (const command of REFUSED_BY_THE_REVIEW)
    it(`refuses ${JSON.stringify(command)}`, () => {
      should(isAllowedRun(command)).equal(false);
    });
});

describe('the run allowlist refuses everything it does not name', () => {
  for (const command of REFUSED_BY_THE_LEAD)
    it(`refuses ${JSON.stringify(command)}`, () => {
      should(isAllowedRun(command)).equal(false);
    });
});

describe('the run allowlist lets plain reads run', () => {
  for (const command of [
    'ls',
    'ls -la src',
    'ls -- src',
    'pwd',
    'cat README.md',
    'cat -n a.ts b.ts',
    'head -n 20 README.md',
    'head -5 README.md',
    'tail -n +5 README.md',
    'tail -20 README.md',
    'wc -l README.md',
    'git status',
    'git status -sb',
    'git status --porcelain=v1',
    'git diff',
    'git diff --stat',
    'git diff --cached -- src',
    'git diff -U3 README.md',
    'git diff --name-only HEAD',
    'git log --oneline -n 5',
    'git log --oneline -5 --graph',
    'git log --max-count=3',
    'git show HEAD',
    'git show --stat origin/main',
    'rg foo src',
    'rg -n foo src/lib README.md',
    'rg -m 3 foo src',
    'grep -n foo README.md',
    'grep -in -A 2 foo README.md',
    'grep -- foo README.md',
    'cat src/.gitignore',
    'ls .github',
  ])
    it(`lets ${JSON.stringify(command)} run`, () => {
      should(isAllowedRun(command)).equal(true);
    });

  it('has a limit a command can reach', () => {
    should(isAllowedRun(`ls ${'a'.repeat(RUN_LIMIT - 3)}`)).equal(true);
    should(isAllowedRun(`ls ${'a'.repeat(RUN_LIMIT - 2)}`)).equal(false);
  });
});
