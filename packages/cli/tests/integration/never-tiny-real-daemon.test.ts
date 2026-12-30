import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * ONLY THESE FOUR (docs/board.md "Never tiny"), run by the real `fy` of a ferret against a real daemon: a colour starts at once, and a wish about
 * the sign-in is held to a plan by the command the refusal prints. The owner then reads one item, which says why in one sentence.
 */

setDefaultTimeout(120_000);

let daemon: RealDaemon;
beforeAll(async () => {
  // The words read here are those of a machine with Loops on, which its owner turned on.
  daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }], {}, { workOn: 'work: on\nplugins:\n  rounds: on\n' });
});
afterAll(async () => await daemon?.dispose());

interface Shown {
  readonly task: { readonly id: string; readonly work?: { readonly stage: string } };
}
interface Asked {
  readonly state: string;
  readonly agenda?: string;
}

const ran = async (who: string, ...args: string[]) => {
  const done = await daemon.fy(who, args);
  expect(done.code, done.err).toBe(0);
  return done;
};
const workOf = async (id: string) => ((await ran('owner', 'task', 'show', id, '--json')).json as Shown).task.work;
const stageOf = async (id: string) => (await workOf(id))?.stage;

/** The owner's own ask, held by `f1`. */
const wish = async (title: string, ask: string): Promise<string> => {
  const flags = ['--kind', 'feature', '--ask', ask, '--ask-source', 'the owner', '--assignee', 'f1', '--json'];
  return ((await ran('owner', 'task', 'new', title, ...flags)).json as Shown).task.id;
};

const TINY = ['--kind', 'make', '--size', 'tiny', '--risk', 'low'];
const SAID: Readonly<Record<string, string>> = {
  '## Done when': '- G1: a guest stays signed in for a month',
  '## Built check': '- run: bun test (proves G1)',
  '## Fits with the open work': 'nothing fits: a sign-in of its own',
};

describe('what is never tiny', () => {
  it('should let a colour start at once', async () => {
    const id = await wish('Kitchen clock', 'Make the kitchen clock green.');
    await ran('f1', 'task', 'triage', id, ...TINY);
    should(await stageOf(id)).equal('work');
  });

  it('should hold the sign-in to a plan, and tell the owner why on one item', async () => {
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
