import { describe, expect, test } from 'bun:test';
import { isReadOnlyCommand, namesPlaceOutright } from '../../../daemon/reader/lib/read-only-command.ts';

describe('isReadOnlyCommand', () => {
  test.each([
    'cat a.txt',
    'ls -la src',
    "sed -n '10,40p' file.ts",
    'find . -name "*.ts"',
    '/usr/bin/wc -l a.txt',
    'tree -L 2 src',
    'tree -a -I node_modules',
    'uniq a.txt',
    'uniq -f 1 a.txt',
    'file a.bin',
    'file --brief --mime a.bin',
    'sed -n 1,5p a.txt',
    "sed -n -e 1p -e '3,4p' a.txt",
    'sed --quiet --expression=2p a.txt',
    'sed -ne 2p a.txt',
    'sed -n -E 1p a.txt',
  ])('reads only: %s', command => {
    expect(isReadOnlyCommand(command)).toBe(true);
  });

  test.each([
    '',
    '   ',
    'rm -rf build',
    'cat a.txt > b.txt',
    'cat a.txt >> b.txt',
    'ls; rm x',
    'ls && rm x',
    'ls || rm x',
    'echo $(rm x)',
    'echo `rm x`',
    'cat ${HOME}/x',
    'ls &',
    'cat < in.txt',
    'cat a.txt\nrm b.txt',
    'git commit -m x',
    'git',
    'git diff --output=out.patch',
    'git -C /work',
    "sed -i 's/a/b/' file.ts",
    'sed -n -i 5p file.ts',
    'sed -n --in-place 5p file.ts',
    'sed -n --in-place=.bak 1p a.txt',
    'sed -n --in-pl=.bak 1p a.txt',
    "sed -n -e 1p -e 'w out.txt' a.txt",
    "sed -n -e 'w out.txt' a.txt",
    "sed -n 'w out.txt' a.txt",
    'sed -n 1p -f script.sed a.txt',
    "sed -n --expression='w out.txt' a.txt",
    "sed -n -e 1p -e '1e id' a.txt",
    'sed -n -x 1p a.txt',
    'sed -n --unknown 1p a.txt',
    'sort --out=out.txt in.txt',
    'sort --o out.txt in.txt',
    'sort --compress-p ./run a.txt',
    'file --comp -m m',
    'file --c -m m',
    'git grep -O less needle',
    'git grep -Oless needle',
    'git grep -nOless needle',
    'git grep --open-files-in-pager=less needle',
    'git grep --open-files needle',
    'git log --out=out.patch',
    "sed 's/a/b/' file.ts",
    'sed -n',
    'find . -delete',
    'find . -exec rm {} +',
    'sort -o out.txt in.txt',
    'sort --output=out.txt in.txt',
    'rg --pre ./run needle',
    'rg --hostname-bin ./run needle',
    'sort --compress-program ./run a.txt',
    'tree -o listing.txt',
    'tree -a -o listing.txt src',
    'tree -ao listing.txt',
    'tree -olisting.txt',
    'tree --output listing.txt',
    'tree -R src',
    'tree -H . -o out.html',
    'uniq in.txt out.txt',
    'uniq -c in.txt out.txt',
    'uniq -f 1 in.txt out.txt',
    'uniq --skip-fields=1 in.txt out.txt',
    'uniq --skip-fields 1 in.txt out.txt',
    'uniq -cf 1 in.txt out.txt',
    'uniq -- in.txt out.txt',
    'file -C -m magic',
    'file --compile',
    'cat a.txt | tee b.txt',
    'cat a.txt |',
    'curl https://example.test',
    'make build',
  ])('does not provably read only: %j', command => {
    expect(isReadOnlyCommand(command)).toBe(false);
  });
});

describe('namesPlaceOutright', () => {
  test.each([
    'cat /p/a.txt',
    'find /p -name x',
    "grep -rn 'needle' /p/src",
    'head -n 20 /p/a.txt',
    "sed -n '10,40p' /p/a.ts",
    'cat /p/a.txt | head -20',
  ])('does not depend on the folder it runs in: %s', command => {
    expect(namesPlaceOutright(command)).toBe(true);
  });

  test.each([
    'cat a.txt',
    'cat README.md',
    'ls',
    'ls src',
    'git status',
    'git log --oneline',
    'git -C work status',
    'rg needle',
    'rg needle src',
    'cat /p/a.txt b.txt',
    'cat /p/a.txt ../b.txt',
    'cat ./a.txt',
    'cat /p/a.txt | grep x b.txt',
    'pwd',
    'grep -f pats.txt /p/x',
    'grep --file=pats.txt /p/x',
    'grep -nf pats.txt /p/x',
    'grep -fpats.txt /p/x',
    'grep -f',
    'grep -f /p/pats.txt x.txt',
    'rg -f pats.txt /p/src',
    'jq -f prog.jq /p/a.json',
  ])('depends on the folder it runs in: %s', command => {
    expect(namesPlaceOutright(command)).toBe(false);
  });
});

describe('quoted words are decoded before they are judged', () => {
  test.each([
    "sort '-o' out.txt in.txt",
    'sort "--output=out.txt" in.txt',
    "sort --out'put'=out.txt in.txt",
    'sort -\\o out.txt in.txt',
    "sort --compress-program='./run' a.txt",
    "sed -n 5p '-i' file.ts",
    "sed '-i' -n 5p file.ts",
    "sed -n '5p' '--in-place=.bak' file.ts",
    "sed -n -e '5p' '-f' script.sed",
    "find . '-delete'",
    'find . "-exec" rm {} +',
    "git diff '--output=out.patch'",
    "git grep '-O' less needle",
    "rg '--pre' ./run needle",
    "tree '-o' listing.txt",
    'uniq "in.txt" "out.txt"',
    "file '-C' -m magic",
    "cat 'a.txt' 'unterminated",
    'cat "a.txt',
    'cat a\\',
    'sort "$HOME" -o out.txt',
    'cat a.txt | | wc',
  ])('does not provably read only: %j', command => {
    expect(isReadOnlyCommand(command)).toBe(false);
  });

  test.each(["find . -name '*.ts'", "sed -n '10,40p' file.ts", "grep -n 'a b' file.ts", "uniq 'in.txt'"])(
    'still reads only once decoded: %j',
    command => {
      expect(isReadOnlyCommand(command)).toBe(true);
    },
  );

  test('a tilde is never taken for the home folder', () => {
    expect(namesPlaceOutright("cat '~/a.txt'")).toBe(false);
    expect(isReadOnlyCommand('cat ~/a.txt')).toBe(false);
  });
});

describe('a pattern file or search path must itself be absolute', () => {
  test.each([
    'rg -f /tmp/p.txt',
    'rg --file /tmp/p.txt',
    'rg -f /tmp/p.txt | wc -l',
    'grep -f 123 /tmp/in.txt',
    'grep --file=123 /tmp/in.txt',
    'jq -f 123 /tmp/in.json',
    'grep pat 123',
    'cat 123',
    'cat -n 123',
    'head -n 5 123',
    'cat /p/a.txt | ls',
    'cat /p/a.txt | grep -r pat',
    'cat /p/a.txt | rg -r x -f /tmp/p.txt',
    'grep -rn needle',
    'rg needle -m 5',
    'git diff /p/a.ts',
    'rg -f /tmp/p.txt /tmp/src',
    'grep -f /tmp/p.txt /tmp/in.txt',
  ])('depends on the folder it runs in: %s', command => {
    expect(namesPlaceOutright(command)).toBe(false);
  });

  test.each([
    'head -n 5 /p/a.txt',
    'grep -m 5 needle /p/a.txt',
    'grep -nA 3 needle /p/a.txt',
    'tail --lines 5 /p/a.txt',
    'cat /p/a.txt | grep -c x | wc -l',
    'grep -rn needle /p/src',
  ])('does not depend on the folder it runs in: %s', command => {
    expect(namesPlaceOutright(command)).toBe(true);
  });
});

describe('round 2: an allow list, exact spellings only', () => {
  const notRead = [
    // ANSI-C and other quoting the classifier cannot decode safely
    "sort $'-o' out.txt in.txt",
    "sort $'--output=out.txt' in.txt",
    "sort --out'put'=out.txt in.txt",
    'sort "-"o out.txt',
    'sort $HOME/a.txt',
    'cat "$HOME/a"',
    'cat a*.txt',
    'cat a?.txt',
    'cat [ab].txt',
    'cat {a,b}.txt',
    'cat ~/a.txt',
    'cat \\a.txt',
    'cat a.txt #c',
    // abbreviations and unknown long options
    'grep --fil=123 /tmp/a /tmp/b',
    'grep --file=/tmp/p.txt /tmp/a',
    'grep -f /tmp/p.txt /tmp/a',
    'rg --ignore-file=ignore.txt needle /p',
    'rg --ignore-file ignore.txt needle /p',
    'rg --pre ./run needle /p',
    'rg --pr ./run needle /p',
    'rg --no-config needle /p',
    'grep --include=*.ts -r needle /p',
    'sort --rev a.txt',
    'sort --reverse=x a.txt',
    'cat --number-nonblank=3 a',
    'ls --all=x',
    // combined short flags only when every letter is listed
    'ls -lZ',
    'sort -ro out.txt',
    'tail -f a.txt',
    'tail -F a.txt',
    'head -z a',
    'find . -newer other.txt',
    'find . -fprint out.txt',
    'find . -ls',
    'find . ( -name a )',
    'git -c core.pager=x log',
    'git log --ext-diff',
    'git diff --textconv',
    'git log --format=%H --output=x',
    'git status --ignore-submodules=x --foo',
    'git show --stat -O orderfile',
    'xargs cat',
    './cat a.txt',
    '/tmp/evil/cat a.txt',
    'env cat a.txt',
    // round 3: rg --files walks every path it is given, and a wrapper's quoting is the OUTER shell's to expand
    'rg --files',
    'rg --files src /tmp/shared',
    'rg --files /tmp/shared',
    'bash -c "cat \'/tmp/$PWD/x\'"',
    'bash -c "cat /p/a.txt"',
    "bash -c 'cat /p/a.txt'",
    'bash -lc cat /p/a.txt',
    'bash -lc rg needle src',
    "sh -c 'cat /p/a.txt'",
    'zsh -c "git -C /p status"',
    'dash -c "ls /p"',
    '"cat /p/a.txt"',
    // round 4: rg applies a glob relative to the working directory even under an absolute search root
    "rg --glob '!/search/skip.txt' needle /tmp/search",
    "rg -g '!/search/skip.txt' needle /tmp/search",
    "rg --glob='!/search/skip.txt' needle /tmp/search",
    'rg -g "*.ts" needle /p/src',
    "rg --iglob '*.ts' needle /p/src",
  ];
  test.each(notRead)('is not counted as a read: %j', command => {
    expect(isReadOnlyCommand(command)).toBe(false);
  });

  test.each(['sort -ro out.txt', 'sort --output=out.txt in.txt'])(
    'never counts a write across folders: %j',
    command => {
      expect(namesPlaceOutright(command)).toBe(false);
    },
  );

  test.each([
    'cat /p/a.txt',
    'ls -la /p',
    'head -n 5 /p/a.txt',
    'head -5 /p/a.txt',
    'tail -n 20 /p/a.txt',
    'grep -rn needle /p/src',
    'grep -nA 3 needle /p/a.txt',
    'grep -e needle -m 5 /p/a.txt',
    "grep --include '*.ts' -rn needle /p/src",
    "find /p -name '*.ts' -type f -maxdepth 3",
    "sed -n '10,40p' /p/a.ts",
    'sed -ne 5p /p/a.ts',
    'wc -l /p/a.txt',
    'jq -r .name /p/a.json',
    'tree -L 2 -a /p',
    'file --brief /p/a.bin',
    'du -sh /p',
  ])('is a read that names its place: %j', command => {
    expect(isReadOnlyCommand(command)).toBe(true);
    expect(namesPlaceOutright(command)).toBe(true);
  });

  test.each(['cat a.txt', 'ls -la', "sed -n '10,40p' a.ts"])('is a read but depends on the folder: %j', command => {
    expect(isReadOnlyCommand(command)).toBe(true);
    expect(namesPlaceOutright(command)).toBe(false);
  });
});

describe('round 5: git that can write the index, and paths that are not really absolute', () => {
  test.each([
    'git status',
    'git status --short',
    'git -C /p status --short',
    'git diff',
    'git -C /p diff --stat',
    'git status --no-optional-locks',
    'git -C /p --no-optional-locks status',
    'git --no-pager --no-optional-locks status',
    'git --no-optional-locks --no-optional-locks status',
    'git --no-optional-locks',
  ])('does not count a status or diff that may refresh the index: %s', command => {
    expect(isReadOnlyCommand(command)).toBe(false);
  });

  test.each([
    'cat /proc/self/cwd/README.md',
    'cat /proc/1234/cwd/a',
    'cat /proc',
    'cat /dev/fd/3',
    'cat /dev/stdin',
    'cat /dev/stdout',
    'cat /dev/stderr',
    'cat /tmp/../proc/self/cwd/a',
    'cat /tmp/./a',
    'cat /p//a',
    'cat /p/a/..',
    'git --no-optional-locks -C /proc/self/cwd status',
    'git -C /dev/fd/3 log',
    'git -C /p/../proc/self/cwd log',
  ])('is not proven absolute: %s', command => {
    expect(namesPlaceOutright(command)).toBe(false);
  });

  test.each(['cat /p/a.txt', 'cat /procs/a', 'cat /dev/null', 'cat /dev/fdx', 'ls /p/'])(
    'is proven absolute: %s',
    command => {
      expect(namesPlaceOutright(command)).toBe(true);
    },
  );
});

describe('round 6: no git form that can print a patch', () => {
  // A text conversion driver (diff.<driver>.textconv with cachetextconv) writes Git objects and a notes ref on a cache
  // miss, and diff, log, show and blame all enable it by default: none of them may count as a repeat read.
  test.each([
    'git --no-optional-locks diff',
    'git --no-optional-locks diff --stat',
    'git --no-optional-locks -C /p diff --cached',
    'git --no-optional-locks -C /p diff --no-ext-diff --patch',
    'git -C /p log',
    'git -C /p log --oneline -5',
    'git -C /p log -p',
    'git -C /p log --patch --no-merges',
    'git -C /p log --stat',
    'git -C /p show HEAD',
    'git -C /p show --stat HEAD',
    'git -C /p show --no-ext-diff HEAD',
    'git -C /p blame README.md',
    'git -C /p blame -w -L 1 README.md',
    'git --no-pager -C /p log --format=%H',
  ])('is not counted: %s', command => {
    expect(isReadOnlyCommand(command)).toBe(false);
    expect(namesPlaceOutright(command)).toBe(false);
  });
});

describe('round 7: no git command is ever counted', () => {
  // Split index, FSMonitor, lazy fetch in a partial clone and configured pagers make every git form a possible writer.
  test.each([
    'git --no-optional-locks status',
    'git --no-optional-locks status --short',
    'git --no-optional-locks -C /p status --porcelain',
    'git --no-pager --no-optional-locks status',
    'git --no-lazy-fetch --no-pager -C /p cat-file -p HEAD',
    'git -C /p ls-files',
    'git -C /p ls-tree -l HEAD',
    'git -C /p rev-parse HEAD',
    'git -C /p rev-list --count HEAD',
    'git -C /p grep -n needle',
    'git -C /p describe --tags',
    'git -C /p shortlog -sn',
    'git -C /p cat-file -p HEAD',
    '/usr/bin/git -C /p ls-files',
    'git',
    'git log',
  ])('is not counted: %s', command => {
    expect(isReadOnlyCommand(command)).toBe(false);
    expect(namesPlaceOutright(command)).toBe(false);
  });
});

describe('round 8: no sort, no rg, and a process path is never an operand', () => {
  // GNU sort writes temporary runs past its memory buffer; rg reads RIPGREP_CONFIG_PATH (a relative one differs per folder).
  test.each([
    'sort a.txt',
    'sort -rn /p/a.txt',
    'sort -u /p/a.txt | uniq -c',
    'cat /p/a.txt | sort',
    'rg needle /p/src',
    'rg -n -A 2 needle /p/src',
    "rg 'two words' /p/src",
    'rg needle',
    'cat /p/a.txt | rg needle',
    // a process-relative operand is wrong even when the folder is known
    'cat /proc/self/stat',
    'cat /proc/self/cwd/README.md',
    'ls /proc',
    'cat /dev/fd/3',
    'cat /dev/stdin',
    'cat /p/../proc/self/stat',
    'cat /p/./a',
    'cat /p//a',
    'cat ../README.md',
    'cat a/../../README.md',
    'grep -n needle /proc/self/status',
    'find /proc -name stat',
    'head -n 5 /dev/stdin',
  ])('is not counted at all: %s', command => {
    expect(isReadOnlyCommand(command)).toBe(false);
    expect(namesPlaceOutright(command)).toBe(false);
  });

  test.each([
    'cat README.md',
    'cat ./README.md',
    'cat src/a.ts src/b.ts',
    'ls -la src',
    'grep -rn needle src',
    'cat /p/a.txt',
    'cat /procs/a',
    'cat /dev/null',
  ])('a stable operand is still a read: %s', command => {
    expect(isReadOnlyCommand(command)).toBe(true);
  });
});

describe('round 9: a relative operand is resolved against the recorded folder first, and uniq is gone', () => {
  test.each([
    ['cat proc/self/stat', '/'],
    ['cat proc/self/cwd/README.md', '/'],
    ['cat dev/fd/3', '/'],
    ['cat fd/3', '/dev'],
    ['cat ../proc/self/stat', '/p'],
    ['cat ../../proc/self/stat', '/p/one'],
    ['cat stat', '/proc/self'],
    ['ls proc', '/'],
    ['grep -n needle proc/self/status', '/'],
  ])('resolves to a process path, so it is not counted: %s from %s', (command, folder) => {
    expect(isReadOnlyCommand(command, folder)).toBe(false);
  });

  test.each([
    ['cat proc/self/stat', '/p'],
    ['cat README.md', '/'],
    ['cat ../README.md', '/p/one'],
    ['cat ../../x', '/p'],
    ['cat ./a/../b', '/p'],
    ['ls', '/proc2'],
    ['cat procs/a', '/'],
    ['cat /p/a.txt', '/p'],
  ])('resolves to a stable place, so it is a read: %s from %s', (command, folder) => {
    expect(isReadOnlyCommand(command, folder)).toBe(true);
  });

  test.each(['uniq a.txt', 'uniq -c /p/a.txt', 'uniq /p/a.txt -c', 'uniq /p/a.txt /p/b.txt', 'cat /p/a.txt | uniq -c'])(
    'is not counted: %s',
    command => {
      expect(isReadOnlyCommand(command)).toBe(false);
      expect(namesPlaceOutright(command)).toBe(false);
    },
  );
});
