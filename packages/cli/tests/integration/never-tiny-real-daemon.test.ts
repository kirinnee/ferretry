import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { bootWithLoops, steps, TINY } from './support/never-tiny-steps.ts';
import type { RealDaemon } from './support/real-daemon.ts';

/**
 * ONLY THESE FOUR (docs/board.md "Never tiny"), run by the real `fy` of a ferret against a real daemon: a wish about the
 * sign-in is held to a plan by the command the refusal prints. The owner then reads one item, which says why in one sentence. What starts at
 * once: `starts-at-once-real-daemon.test.ts`.
 */

setDefaultTimeout(120_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootWithLoops();
});
afterAll(async () => await daemon?.dispose());

interface Asked {
  readonly state: string;
  readonly agenda?: string;
}

const SAID: Readonly<Record<string, string>> = {
  '## Done when': '- G1: a guest stays signed in for a month',
  '## Built check': '- run: bun test (proves G1)',
  '## Fits with the open work': 'nothing fits: a sign-in of its own',
};

describe('what is never tiny', () => {
  it('should hold the sign-in to a plan, and tell the owner why on one item', async () => {
    const { ran, workOf, stageOf, wish } = steps(daemon);
    const id = await wish('Garden guests', 'Keep my guests signed in for a month.');
    const refused = await daemon.fy('f1', ['task', 'triage', id, ...TINY]);
    expect(refused.code).not.toBe(0);
    should(refused.err).containEql(`&${id} is about the sign-in ("signed in"), which always gets a plan first`);
    should(await stageOf(id)).equal('triage');

    // The command as it is printed, with its one line filled in.
    const command = /run `fy ([^`]+)`/u.exec(refused.err)?.[1] ?? '';
    await ran('f1', ...command.split(' '));
    await ran('f1', 'task', 'stage', id, 'spec', '--reason', 'triaged');
    const template = await ran('f1', 'task', 'spec', '--template', 'make');
    const file = join(mkdtempSync(join(tmpdir(), 'fy-plan-')), 'plan.md');
    const lines = template.out.split('\n');
    writeFileSync(
      file,
      lines.flatMap(line => (line.startsWith('## ') ? [line, SAID[line] ?? 'said', ''] : [line])).join('\n'),
    );
    await ran('f1', 'task', 'spec', id, '--file', file);
    should(await stageOf(id)).equal('spec');

    // The task names its one question, and the yes is the owner's.
    const spec = JSON.parse((await daemon.call('GET', `/v1/board/tasks/${id}/spec`)).text) as Asked;
    should(spec.state).equal('waiting-owner');
    const item = await ran('owner', 'topic', 'agenda', 'show', spec.agenda ?? '');
    should(item.out).containEql('This is about the sign-in, so I show you the plan first.');
    should(item.out).not.containEql('another ferret');
  });
});
