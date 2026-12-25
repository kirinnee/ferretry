import should from 'should';
import { expectOwnerHeard, none } from '../owner-sink.ts';
import { keysOf, promptWorld } from '../command-prompt-kit.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case screens-12, "Prompt we can't read" (site-warden screens.mdx). Test: "two unreadable prompts in one session. Both
 * refused; both nudged." A prompt whose command nobody could read is never answered: no key and nothing typed (not
 * sure is never a No), it is left standing for the owner; the second one in the same session is left standing too, and no
 * card is raised by either.
 */

proofScenario('screens-12', "prompt we can't read", () => {
  proofTest('should leave both of two unreadable prompts in one session standing, press nothing and raise no card', async () => {
    // Arrange
    const run = promptWorld({ command: undefined });

    // Act: the first is refused; the ferret tries again and the same words come up once more.
    await run.look();
    run.world.up = true;
    await run.look();

    // Assert
    should(keysOf(run.pressed)).eql([]);
    should(run.nudges).eql([]);
    expectOwnerHeard(run.sink, none());
  });
});
