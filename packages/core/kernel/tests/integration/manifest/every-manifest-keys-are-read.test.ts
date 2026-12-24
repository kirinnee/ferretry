import { expect, test } from 'bun:test';
import { unreadKeyProblems } from '../../../manifest/index.ts';
import { daemonImplementations } from '../../../src/generated/plugins.ts';

/**
 * EVERY REAL MANIFEST NAMES ONLY KEYS THE HOST READS. The Mailbox's state declaration sat beside `data` (not in it) from
 * Dec 20 and nothing said so: its state port declared no file. This walks the generated registry, so a new manifest with
 * such a key is red here, with the sentence naming where it belonged. (The type of `definePlugin` says it at the declaration;
 * this catches a manifest typed loosely, and it needs no exemption list.)
 */
test('no manifest in the registry has a key the host reads nothing from', () => {
  const problems = daemonImplementations.flatMap(implementation => unreadKeyProblems(implementation.manifest));
  expect(daemonImplementations.length).toBeGreaterThan(20);
  expect(problems).toEqual([]);
});
