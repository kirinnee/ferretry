import { afterEach, describe, expect, test } from 'bun:test';
import type { HarnessProgramSource } from '@ferretry/plugin-logins/contract';
import { registeredCodex } from '../support/registered.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe('Logins asks Codex where its program is', () => {
  test('the answer is the lookup a Codex start uses: a path, not a name', async () => {
    const box = registeredCodex();
    cleanups.push(box.cleanup);
    const slot = box.buildHalf().hooks['logins.harness-programs:codex'] as HarnessProgramSource;
    expect(await slot.locate()).toEqual({ found: true, path: '/opt/bin/codex' });
  });
});
