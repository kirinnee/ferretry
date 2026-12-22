import { describe, it } from 'bun:test';

import should from 'should';
import { explainBoardRefusal, explainingRefusals } from '../../../cli/lib/board-refusal.ts';

/** What the shell's client throws for a refusal: an error with the daemon's code (and, when kept, its body). */
class DaemonRefusal extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | undefined,
    readonly body?: unknown,
  ) {
    super(message);
  }
}
const refused = (code: string | undefined, body?: unknown, message = 'the daemon says no') =>
  new DaemonRefusal(message, 409, code, body);

describe('explainBoardRefusal', () => {
  it('should print the daemon’s message with its code', () => {
    // Act + Assert
    should(explainBoardRefusal(refused('reason-required', undefined, 'a move back says why'))).equal(
      'a move back says why (reason-required)',
    );
  });

  it('should list who may do it instead, in words, when the refusal carries standings', () => {
    // Arrange
    const standings = ['owner-human', 'owner', 'ancestor', 'assignee-lead', 'assignee', 'daemon', 'reader'];

    // Act
    const text = explainBoardRefusal(refused('forbidden', { allowed: standings }));

    // Assert
    should(text).equal(
      [
        'the daemon says no (forbidden)',
        'who may do this instead:',
        '  - the owner (a person, from the app or the CLI outside a ferret)',
        "  - the task's owner ferret",
        "  - a ferret above the task's owner (its lead)",
        "  - a ferret above the task's assignee (for drop and reassign only)",
        '  - the ferret it is assigned to',
        '  - the daemon itself',
        '  - anyone who can read the board',
      ].join('\n'),
    );
  });

  it('should echo a standing it does not know, and ignore non-string entries', () => {
    // Act
    const text = explainBoardRefusal(refused('forbidden', { allowed: ['wizard', 7, null] }));

    // Assert
    should(text).equal('the daemon says no (forbidden)\nwho may do this instead:\n  - wizard');
  });

  it('should print no standings when the body has none, is not an object, or holds a non-list', () => {
    // Act + Assert
    for (const body of [undefined, null, 'text', {}, { allowed: 'owner' }, { allowed: [] }]) {
      should(explainBoardRefusal(refused('forbidden', body))).equal('the daemon says no (forbidden)');
    }
  });

  it('should leave anything that is not a board refusal alone', () => {
    // Act + Assert
    should(explainBoardRefusal(new Error('boom'))).be.undefined();
    should(explainBoardRefusal('text')).be.undefined();
    should(explainBoardRefusal(refused('rate_limited'))).be.undefined();
    should(explainBoardRefusal(refused(undefined))).be.undefined();
  });
});

describe('explainingRefusals', () => {
  it('should return the work’s value untouched', async () => {
    // Act + Assert
    should(await explainingRefusals(() => Promise.resolve(7))).equal(7);
  });

  it('should turn a board refusal into a CLI refusal carrying the explanation', async () => {
    // Act
    const failure = await explainingRefusals(() =>
      Promise.reject(refused('cycle', undefined, 'F1 would wait on itself')),
    ).catch((error: unknown) => error);

    // Assert
    should(failure).be.an.Error();
    should((failure as Error).name).equal('CliInputError');
    should((failure as Error).message).equal('F1 would wait on itself (cycle)');
  });

  it('should let every other failure through unchanged', async () => {
    // Arrange
    const boom = new Error('socket closed');

    // Act
    const failure = await explainingRefusals(() => Promise.reject(boom)).catch((error: unknown) => error);

    // Assert
    should(failure).equal(boom);
  });
});
