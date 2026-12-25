import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boardSteps } from './support/board-steps.ts';
import { bootRealDaemon } from './support/real-daemon.ts';

/**
 * THE STEPS THE BOARD INSTRUCTION GIVES A LEAD ARE TRUE, end to end and offline: each command it names is run once by the real
 * `fy` against a real `fyd` on a made-up task, spelled as the text spells it (`instructions/board.md`, "Board: the work behind
 * the agenda" and "From a wish to work"): `fy board`, `task show --yaml`, `task patch`, `task stage`, `task depend`/`block`,
 * `task triage`, `task spec`, the flags `--parent`, `--approval` and `--private`, and `fy signal done`. A command may stop at
 * its own first refusal (a round needs a builder that can start, a watch waits for the owner's yes); what is proved is that
 * the words parse and reach the right check, never a usage error. The Loops commands (`round`, `watch`), on and off, are in
 * `board-steps-loops-real-daemon.test.ts` and `board-steps-loops-off-real-daemon.test.ts` (one daemon in each of the three files, so
 * each stays far under the 30 s a test file may take).
 */

setDefaultTimeout(180_000);

const BOARD_RULE = join(import.meta.dir, '../../../plugins/board/instructions/board.md');

let scratch: string;
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'fy-board-steps-'));
});
afterAll(async () => {
  if (scratch !== undefined) await rm(scratch, { recursive: true, force: true });
});

describe('the steps of the Board instruction, with the real CLI and a real daemon', () => {
  it('names the commands the text promises', async () => {
    const rule = await readFile(BOARD_RULE, 'utf8');
    const section = rule.slice(rule.indexOf('## From a wish to work'));
    expect(section).toStartWith('## From a wish to work');
    for (const word of [
      'fy task triage F12',
      'fy task stage F12 spec',
      'fy task spec --template make',
      'fy task spec F12 --file s.md',
    ])
      expect(section).toContain(word);
    for (const word of [
      '`fy board`',
      '`--parent`',
      '`--approval <item>`',
      '`--private`',
      '`fy task show <id> --yaml`',
      '`fy task patch <id> --file f`',
      '`fy task stage <id> <stage> --reason "<why>"`',
      '`fy task depend`/`block`',
      '`fy signal done`',
    ])
      expect(rule).toContain(word);
  });

  it('runs every Board command the text gives, with the real CLI', async () => {
    const daemon = await bootRealDaemon([{ id: 'fx-lead', mode: 'auto' }], {}, { workOn: true });
    try {
      console.log((await boardSteps(daemon, scratch)).join('\n\n'));
    } finally {
      await daemon.dispose();
    }
  });
});
