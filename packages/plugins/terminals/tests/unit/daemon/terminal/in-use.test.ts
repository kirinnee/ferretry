import { describe, it } from 'bun:test';
import should from 'should';
import { terminalInUse } from '../../../../daemon/lib/terminal/in-use.ts';

describe('terminalInUse', () => {
  const cases: ReadonlyArray<{
    readonly when: string;
    readonly driving: string | undefined;
    readonly foreground: string | undefined;
    readonly expected: ReturnType<typeof terminalInUse>;
  }> = [
    { when: 'a shell sits at its prompt', driving: undefined, foreground: 'zsh', expected: undefined },
    { when: 'a login shell sits at its prompt', driving: undefined, foreground: '-bash', expected: undefined },
    { when: 'tmux named no foreground', driving: undefined, foreground: undefined, expected: undefined },
    { when: 'the foreground name is blank', driving: undefined, foreground: '  ', expected: undefined },
    {
      when: 'a program runs in the foreground',
      driving: undefined,
      foreground: 'bun',
      expected: { by: 'job', name: 'bun' },
    },
    { when: 'a ferret is driving', driving: 'Kit', foreground: 'zsh', expected: { by: 'ferret', name: 'Kit' } },
    {
      when: 'a ferret is driving a running program',
      driving: 'Kit',
      foreground: 'bun',
      expected: { by: 'ferret', name: 'Kit' },
    },
    { when: 'the driving name is empty', driving: '', foreground: 'zsh', expected: { by: 'ferret', name: 'a ferret' } },
  ];

  for (const row of cases)
    it(`should answer ${JSON.stringify(row.expected ?? 'not in use')} when ${row.when}`, () => {
      // Act
      const answer = terminalInUse(row.driving, row.foreground);

      // Assert
      should(answer).deepEqual(row.expected);
    });

  it('should keep a long program name inside the wire limit', () => {
    // Act
    const answer = terminalInUse(undefined, 'x'.repeat(200));

    // Assert
    should(answer?.name).have.length(64);
  });
});
