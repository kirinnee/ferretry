import { describe, it } from 'bun:test';
import should from 'should';
import { jobList, moveNote, notMovedWords } from '../../daemon/lib/auto-move-words.ts';

const move = (...commands: string[]): string =>
  moveNote(
    'claude-a',
    'claude-b',
    'claude-a hit its usage limit',
    commands.map((command, at) => ({ pid: 40 + at, command })),
  );

describe('a job in the words others read', () => {
  const named = (command: string) => /\((.*)\)$/u.exec(jobList([{ pid: 7, command }]))?.[1];

  it.each([
    ['/usr/bin/bun test', 'bun'],
    ["cd '/w/my app' && cd b; ./gradlew.sh build", 'gradlew.sh'],
    ['cd /w\nmake', 'make'],
    ['env A=1 B="x y" make', 'make'],
    [
      "/bin/zsh -c source /h/.claude/shell-snapshots/s.sh 2>/dev/null || true && eval 'cd /w && make a' < /dev/null && pwd -P >| /tmp/claude-5a4d-cwd",
      'make',
    ],
  ])('should be named by its program, not by the shell or the folder before it: %s', (command, program) => {
    should(named(command)).equal(program);
  });

  it.each([
    'KEY=hunter2',
    'KEY="hunter2 and',
    'KEY=hunter2;make',
    'KEY=$(echo hunter2 | tr a b) make',
    'KEY=`echo hunter2 | tr a b` make',
    '$KEY make',
    '(TOKEN=abc/hunter2 make dev)',
    'cd /w && (KEY=ab/hunter2 make)',
    'KEY=$(pwd)/hunter2 make',
    'hunter2/',
    'hunter2=/make',
    '',
  ])('should never show a value that stands before the program: %s', command => {
    should(named(command)).equal('?');
  });

  it('should show no piece of a value in any of three thousand made-up commands, and still name most programs', () => {
    // Every value is made of these pieces, so a name that holds one was cut out of a value. A fixed seed: a red one is the same one again.
    const PIECES = ['hunter2', 'Zq9', 'k3y', 'pa55'];
    let seed = 20_261_230;
    const next = (): number => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
      return seed / 0x80000000;
    };
    const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)] as T;
    const value = (): string => {
      let made = pick(PIECES);
      while (next() < 0.6) made += pick(['', '/', '//', '+', '=', '-', '.', ':', '@', '%', '~']) + pick(PIECES);
      return made;
    };
    const SPELLED: readonly ((made: string) => string)[] = [
      made => made,
      made => `'${made} ${value()} ${value()}'`,
      made => `"${made} ${value()}"`,
      made => `$(cat x)/${made}`,
      made => `$(pwd)${made}`,
      made => `${made}\\ ${value()}`,
      made => `$HOME/${made}`,
      made => `\`x\`/${made}`,
      made => `'a'"'"'${made}'`,
      made => `$'${made} ${value()}'`,
      made => `\${X:-${made}}`,
    ];
    const variable = (): string => `${pick(['TOKEN', 'x'])}=${pick(SPELLED)(value())}`;
    const BEFORE: readonly (() => string)[] = [
      () => `${variable()} `,
      () => `env ${variable()} `,
      () => `export ${variable()}; `,
      () => `${variable()}\n`,
      () => `[ -n ${pick(SPELLED)(value())} ] && `,
      () => pick(['cd /w && ', "cd '/a b'; ", '(', '{ ', '( ', 'if true; then ']),
    ];
    const PROGRAMS = ['make', './run.sh', '/usr/bin/node', '~/bin/tool'];
    const shown: string[] = [];
    let programs = 0;
    for (let count = 0; count < 3_000; count += 1) {
      const before = Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick(BEFORE)()).join('');
      const command = `${before}${pick(PROGRAMS)} --key ${pick(SPELLED)(value())}`;
      const name = named(command) ?? '';
      if (PIECES.some(piece => name.includes(piece))) shown.push(command);
      if (PROGRAMS.some(program => program.split('/').at(-1) === name)) programs += 1;
    }
    should(shown).deepEqual([]);
    should(programs).be.above(500);
  });

  it('should leave a value out and still name the program', () => {
    should(named('export KEY=ab/hunter2; make')).equal('export');
    for (const command of ['KEY=hunter2 make', "KEY='hunter2 x' make", 'KEY=hunter2\\ x make'])
      should(named(command)).equal('make');
  });
});

describe('what a moved ferret is told of the jobs that were stopped for it', () => {
  it('should say nothing of jobs when none was stopped', () => {
    should(move()).equal("Ferretry's Warden moved you from claude-a to claude-b because claude-a hit its usage limit.");
    should(notMovedWords([])).equal('');
  });

  it('should give each job back as a line that can be run as it stands: a name, and the command as ONE word of a shell', () => {
    // Arrange
    const commands = ["bun run dev --title 'my app'", '/usr/bin/Python3.12 -m http.server', './.build/7zip.sh a'];

    // Act
    const words = move(...commands);

    // Assert
    should(words).containEql('it stopped 3 background jobs you had started');
    should(words.split('\n').slice(1)).eql([
      "- fy job run --name bun -- 'bun run dev --title '\\''my app'\\'''",
      "- fy job run --name python3 -- '/usr/bin/Python3.12 -m http.server'",
      "- fy job run --name zip -- './.build/7zip.sh a'",
    ]);
  });

  it('should call a program with no letter in its name just a job, and not write out a command without an end', () => {
    // Act
    const words = move('./42 --now', `node ${'x'.repeat(5_000)}`);

    // Assert
    should(words).containEql("- fy job run --name job -- './42 --now'");
    should(words).containEql("- fy job run --name node -- '<its command>' (it began with 'node xxx");
    should(words.length).be.below(700);
  });

  it('should say that a masked command is not the one to start, so nobody runs it with the mask in it', () => {
    // Act
    const words = moveNote('a', 'b', 'a ended', [
      { pid: 1, command: 'feeder --key ****', masked: true },
      { pid: 2, command: 'make watch' },
    ]);

    // Assert
    should(words.split('\n').slice(1)).eql([
      "- fy job run --name feeder -- 'feeder --key ****' (a secret in it is not shown: write it as you did)",
      "- fy job run --name make -- 'make watch'",
    ]);
  });

  it('should not hand back a line that would start a job twice that it had kept and that still runs', () => {
    // Act
    const words = move("fy job run --name a -- make && fy job run --name b -- 'make b'");

    // Assert
    should(words.split('\n').slice(1)).eql([
      "- what is left of 'fy job run --name a -- make && fy job run --name b -- '\\''make b'\\''' (a job it had kept may still run: `fy job ls` shows it, so do not start that one twice)",
    ]);
  });

  it('should only tell of a job that waits for a person, never say that it was started again or has to be', () => {
    // Act
    const words = move('gh auth login --web');

    // Assert
    should(words).containEql('Nothing started it again. What you still need, start this way');
  });

  it('should tell a ferret that did not move the same, and that it did not', () => {
    // Act
    const words = notMovedWords([{ pid: 1, command: 'make watch' }]);

    // Assert
    should(words).containEql('It had stopped a background job of yours to move you, and the move did not happen.');
    should(words).containEql("- fy job run --name make -- 'make watch'");
  });
});
