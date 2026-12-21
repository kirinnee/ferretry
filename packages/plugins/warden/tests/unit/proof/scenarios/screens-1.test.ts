import should from 'should';
import { expectOwnerHeard, none } from '../owner-sink.ts';
import { promptWorld } from '../command-prompt-kit.ts';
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

const SAFE = ['ls -la', 'git status', 'git diff --stat', 'rg foo src', 'cat README.md'];

proofScenario('screens-1', 'command prompt', () => {
  for (const [kind, command, hint] of UNSAFE)
    proofTest(`should press Esc and send one hint on ${kind}, in one look, with no card`, async () => {
      // Arrange
      const run = promptWorld({ command });

      // Act
      const result = await run.look();

      // Assert
      should(run.pressed).eql(['Escape']);
      should(result).eql({ toTell: [], pressed: 1 });
      should(run.nudges).have.length(1);
      should(run.nudges[0]).match(hint);
      expectOwnerHeard(run.sink, none());
    });

  for (const command of SAFE)
    proofTest(`should press Yes once on ${command}, in one look, with no card`, async () => {
      // Arrange
      const run = promptWorld({ command });

      // Act
      const result = await run.look();

      // Assert
      should(run.pressed).eql(['Enter']);
      should(result).eql({ toTell: [], pressed: 1 });
      should(run.nudges).eql([]);
      expectOwnerHeard(run.sink, none());
    });
});
