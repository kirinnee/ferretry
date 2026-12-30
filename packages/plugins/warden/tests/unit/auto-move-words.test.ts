import { describe, it } from 'bun:test';
import should from 'should';
import { moveNote, notMovedWords } from '../../daemon/lib/auto-move-words.ts';

const move = (...commands: string[]): string =>
  moveNote(
    'claude-a',
    'claude-b',
    'claude-a hit its usage limit',
    commands.map((command, at) => ({ pid: 40 + at, command })),
  );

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
