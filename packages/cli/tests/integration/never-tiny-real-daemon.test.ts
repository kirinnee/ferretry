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
  readonly task: {
    readonly id: string;
    readonly work?: { readonly stage: string; readonly topic?: { readonly id: string } };
  };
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

  it('should let a line of text that names an amount start at once, and hold what is bought to a plan', async () => {
    const line = await wish(
      'Order line',
      'I want a line of text for an order: "2 x Apple, 0.90 dollars". Plan it first.',
    );
    await ran('f1', 'task', 'triage', line, ...TINY);
    should(await stageOf(line)).equal('work');

    const shoes = await wish('Shoes', 'Order shoes, the label says "only 40 euros today".');
    const refused = await daemon.fy('f1', ['task', 'triage', shoes, ...TINY]);
    expect(refused.code).not.toBe(0);
    should(refused.err).containEql(`&${shoes} is about money ("40 euros"), which always gets a plan first`);
    should(await stageOf(shoes)).equal('triage');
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

    // The item lies on the topic the Board gave the task.
    const topic = ((await workOf(id))?.topic?.id ?? '').replace(/^A/u, 'T');
    const list = await ran('owner', 'topic', 'items', topic);
    const ours = list.out.split('\n').filter(line => line.includes('Approve the spec'));
    expect(ours, list.out).toHaveLength(1);
    const item = await ran('owner', 'topic', 'agenda', 'show', /A\d+/u.exec(ours[0] ?? '')?.[0] ?? '');
    should(item.out).containEql('This is about the sign-in, so I show you the plan first.');
    should(item.out).not.containEql('another ferret');
  });
});
