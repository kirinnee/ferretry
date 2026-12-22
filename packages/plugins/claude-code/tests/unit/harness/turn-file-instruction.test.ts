import { describe, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSnapshot } from '@ferretry/kernel/host';
import type { Manifest } from '@ferretry/kernel/manifest';
import should from 'should';
import { homeText } from '../../../daemon/lib/harness/launch.ts';

/**
 * A long message reaches a ferret as a "Read the file …/turns/turn-N.md now…" pointer, and a ferret that narrates reading it
 * shows a person words they never typed. Mailbox owns the sentence that says the file IS the person's message
 * (`instructions/turn-file.md`; its own unit test pins the declaration). This proves a Claude home built from that entry and
 * the real file carries it, for auto and interactive ferrets, lead and helper alike.
 */
const FILE = join(import.meta.dir, '../../../../../core/mailbox/instructions/turn-file.md');
const MAILBOX = {
  id: 'mailbox',
  instructions: [{ id: 'turn-file', text: 'instructions/turn-file.md', when: { role: 'any' } }],
} as unknown as Manifest;
const snapshot = buildSnapshot([MAILBOX], [], () => readFileSync(FILE, 'utf8'));
const WORDS = readFileSync(FILE, 'utf8').trim();

describe('the Claude home a launch writes', () => {
  for (const [mode, permissionMode] of [
    ['auto', 'auto'],
    ['interactive', 'skip'],
  ] as const)
    for (const role of ['lead', 'helper'] as const)
      it(`should tell a ${mode} ${role} to act on a turn file without mentioning it`, () => {
        const instructions = snapshot.instructions.filter(
          entry => entry.when.role === undefined || entry.when.role === 'any' || entry.when.role === role,
        );
        const { memory } = homeText({
          folder: '/work/repo',
          permissionMode,
          instructions,
          parts: [],
          settings: new Map(),
          hooks: new Map(),
        });
        should(memory).containEql(WORDS);
        should(memory).containEql('never mention the file or that you read it');
      });
});
