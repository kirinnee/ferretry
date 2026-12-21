import should from 'should';
import { MAX_KEY_TRIES } from '../../../../daemon/lib/index.ts';
import { expectOwnerHeard, none } from '../owner-sink.ts';
import { keysOf, PROMPT_SESSION, promptWorld } from '../command-prompt-kit.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case screens-2, "One prompt, sixty cards" (site-warden screens.mdx). Test: "a prompt whose countdown ticks for 2
 * minutes. Exactly one episode recorded." The prompt stays up because our key does not take it, the countdown in its
 * question changes every second for 120 looks, and the Warden keeps ONE episode of it: the same one the whole time,
 * a bounded number of key tries, no nudge and no card.
 */

const clock = (second: number): string =>
  `${String(Math.floor((120 - second) / 60))}:${String((120 - second) % 60).padStart(2, '0')}`;

proofScenario('screens-2', 'one prompt, sixty cards', () => {
  proofTest(
    'should record exactly one episode while the countdown ticks for two minutes, and raise no card',
    async () => {
      // Arrange: a command that is safe, a key that never takes.
      const run = promptWorld({ command: 'ls -la', stuck: true });
      const episodes = new Set<string>();

      // Act: 120 looks, one a second, the timer in the question changing each time.
      for (let second = 0; second < 120; second += 1) {
        run.world.countdown = clock(second);
        await run.look();
        for (const key of Object.keys(run.memory())) episodes.add(`${key}:${run.memory()[key]?.[0] ?? ''}`);
      }

      // Assert
      should(episodes.size).equal(1);
      should(Object.keys(run.memory())).have.length(1);
      should(run.pressed.length).be.belowOrEqual(MAX_KEY_TRIES);
      for (const sent of keysOf(run.pressed)) should(sent.session).equal(PROMPT_SESSION);
      // The prompt is autonomous and unresolved: it is handed back to the real watch, which tells the LEAD exactly once (after the key failed MAX_KEY_TRIES times) and raises no card.
      should(run.leads).eql([PROMPT_SESSION]);
      should(run.nudges).eql([]);
      expectOwnerHeard(run.sink, none());
    },
  );
});
