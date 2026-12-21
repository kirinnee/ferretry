import should from 'should';
import { expectOwnerHeard, none } from '../owner-sink.ts';
import { keysOf, PROMPT_SESSION, promptWorld, textsOf } from '../command-prompt-kit.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case screens-12, "Prompt we can't read" (site-warden screens.mdx). Test: "two unreadable prompts in one session. Both
 * refused; both nudged." A prompt whose command nobody could read is refused with Esc and the ferret is told to send it
 * again in plain commands; the second one in the same session is judged afresh, refused and nudged too, and the owner
 * hears nothing from either.
 */

proofScenario('screens-12', "prompt we can't read", () => {
  proofTest('should refuse and nudge both of two unreadable prompts in one session, and raise no card', async () => {
    // Arrange
    const run = promptWorld({ command: undefined });

    // Act: the first is refused; the ferret tries again and the same words come up once more.
    await run.look();
    run.world.up = true;
    await run.look();

    // Assert
    should(keysOf(run.pressed)).eql([
      { session: PROMPT_SESSION, key: 'Escape' },
      { session: PROMPT_SESSION, key: 'Escape' },
    ]);
    should(run.nudges).have.length(2);
    for (const nudge of textsOf(run.nudges)) {
      should(nudge.session).equal(PROMPT_SESSION);
      should(nudge.text).match(/Send it again in plain commands/u);
    }
    expectOwnerHeard(run.sink, none());
  });
});
