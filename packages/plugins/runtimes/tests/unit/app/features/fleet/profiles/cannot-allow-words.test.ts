/**
 * The Runtimes editor draws no Decide line and says the change's own words when a held change's words say it cannot be allowed here. The
 * words are the daemon's (`host/config/held-for-agents.ts`); the kernel's own row holds the same literal, so the two texts cannot drift.
 */
import { expect, test } from 'bun:test';
import { CANNOT_ALLOW_WORDS } from '../../../../../../app/features/fleet/profiles/config-file-editor.tsx';

test('the Runtimes editor reads the same words as the daemon writes', () => {
  expect(CANNOT_ALLOW_WORDS).toBe('you cannot allow it here');
});
