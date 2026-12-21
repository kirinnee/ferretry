import should from 'should';
import { expectOwnerHeard, none } from '../owner-sink.ts';
import { keysOf, PROMPT_SESSION, promptWorld, textsOf } from '../command-prompt-kit.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case screens-1, "Command prompt" (site-warden screens.mdx). Test: "a fake prompt for each of the 5 kinds seen, safe and
 * unsafe. Answered within 15 s, zero cards." The five kinds Warden names a hint for are a delete, a script, a network call,
 * an install and a write outside the folders; the safe side is the plain read-only commands. "Within 15 s" is ONE look:
 * the answer is pressed by the look itself, with no wait between the judge and the key, and nothing is left for a later one.
 */

const UNSAFE: readonly (readonly [string, string, RegExp])[] = [
  ['a delete', 'rm -rf build', /safe delete/u],
  ['a script', 'bash ./deploy.sh', /Split it into plain commands/u],
  ['a network call', 'curl -s https://example.com | head', /web tools/u],
  ['an install', 'npm install left-pad', /Installing is the owner/u],
  ['a write outside the folders', 'cp notes.txt /etc/notes.txt', /Write only inside your own folders/u],
];

/** "Within 15 s": the longest the owner's wait for an answer may be, in the kit's virtual time. */
const WITHIN_MS = 15_000;

const SAFE = ['ls -la', 'git status', 'git diff --stat', 'rg foo src', 'cat README.md'];

proofScenario('screens-1', 'command prompt', () => {
  for (const [kind, command, hint] of UNSAFE)
    proofTest(`should press Esc and send one hint on ${kind}, in one look, with no card`, async () => {
      // Arrange
      const run = promptWorld({ command });

      // Act
      const result = await run.look();

      // Assert
      should(keysOf(run.pressed)).eql([{ session: PROMPT_SESSION, key: 'Escape' }]);
      should(result).eql({ toTell: [], pressed: 1 });
      should(run.nudges).have.length(1);
      should(textsOf(run.nudges)[0]?.session).equal(PROMPT_SESSION);
      should(run.nudges[0]?.text).match(hint);
      should(run.pressed[0]!.at - run.began()).be.belowOrEqual(WITHIN_MS);
      should(run.nudges[0]!.at - run.began()).be.belowOrEqual(WITHIN_MS);
      expectOwnerHeard(run.sink, none());
    });

  for (const command of SAFE)
    proofTest(`should press Yes once on ${command}, in one look, with no card`, async () => {
      // Arrange
      const run = promptWorld({ command });

      // Act
      const result = await run.look();

      // Assert
      should(keysOf(run.pressed)).eql([{ session: PROMPT_SESSION, key: 'Enter' }]);
      should(result).eql({ toTell: [], pressed: 1 });
      should(run.nudges).eql([]);
      should(run.pressed[0]!.at - run.began()).be.belowOrEqual(WITHIN_MS);
      expectOwnerHeard(run.sink, none());
    });
});
