import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * The Work writes of a task against a REAL 5.0 daemon (support/real-daemon.ts): the real `fy` process, the real route
 * spine, grants and Board, on a temp FY_HOME. One journey: `fy task new` → `fy task triage` → `fy task stage`, and the
 * refusals a caller reads, each read back from the task the daemon serves afterwards.
 */

setDefaultTimeout(120_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }], {}, { workOn: true });
});
afterAll(async () => await daemon?.dispose());

interface Shown {
  readonly task: {
    readonly id: string;
    readonly lane?: string;
    readonly work?: { readonly stage: string; readonly kind: string };
    readonly dependsOn: readonly { readonly task: { readonly id: string } }[];
  };
}

const shown = async (id: string): Promise<Shown['task']> => {
  const read = await daemon.fy('owner', ['task', 'show', id, '--json']);
  expect(read.code, read.err).toBe(0);
  return (read.json as Shown).task;
};

/** A task the owner made, said in the owner's own words. With `the owner` as its source it is the owner's own ask; a bare address is not. */
const newTask = async (title: string, ask: string, source = 'https://example.test/chat/1'): Promise<string> => {
  const made = await daemon.fy('owner', [
    'task',
    'new',
    title,
    '--kind',
    'feature',
    '--ask',
    ask,
    '--ask-source',
    source,
    '--assignee',
    'f1',
    '--json',
  ]);
  expect(made.code, made.err).toBe(0);
  return (made.json as Shown).task.id;
};

const FLAGS = [
  '--kind',
  'make',
  '--size',
  'small',
  '--risk',
  'low',
  '--loop',
  'no',
  '--loop-why',
  'easy to see and to undo',
];

/** The two sections the rounds read, in the form they read: a goal with its number, and a command that proves it. */
const FORMED: Readonly<Record<string, string>> = {
  '## Done when': '- G1: the badge is green',
  '## Built check': '- run: bun test (proves G1)',
  '## Fits with the open work': 'nothing fits: a badge of its own',
};

/** The kind's own template written as the task's plan, by `who`. */
const planned = async (id: string, who = 'owner'): Promise<void> => {
  const kind = (await shown(id)).work?.kind ?? 'make';
  const template = await daemon.fy('owner', ['task', 'spec', '--template', kind]);
  expect(template.code, template.err).toBe(0);
  const file = join(mkdtempSync(join(tmpdir(), 'fy-spec-')), 'spec.md');
  // The template is the headings; the spec is words under each.
  writeFileSync(
    file,
    template.out
      .split('\n')
      .flatMap(line => (line.startsWith('## ') ? [line, FORMED[line] ?? 'said', ''] : [line]))
      .join('\n'),
  );
  const written = await daemon.fy(who, ['task', 'spec', id, '--file', file]);
  expect(written.code, written.err).toBe(0);
};

/** The spec a task needs to leave spec, then the owner's yes (which moves the task to work). */
const approved = async (id: string): Promise<void> => {
  await planned(id);
  const said = await daemon.fy('owner', ['task', 'approve', id]);
  expect(said.code, said.err).toBe(0);
  should((await shown(id)).work?.stage).equal('work');
};

describe('fy task triage and fy task stage', () => {
  it('should take a task from new through triage to built, and say where it stands each time', async () => {
    const id = await newTask('Badge colour', 'Make the badge green.');

    const triaged = await daemon.fy('owner', ['task', 'triage', id, ...FLAGS]);
    expect(triaged.code, triaged.err).toBe(0);
    should(triaged.out).match(new RegExp(`&${id} triaged — next: spec`, 'u'));
    should(await shown(id)).containEql({ lane: 'new' });
    should((await shown(id)).work).containEql({ kind: 'make', stage: 'triage' });

    for (const stage of ['spec', 'work', 'built']) {
      if (stage === 'work') {
        await approved(id);
        continue;
      }
      const moved = await daemon.fy('owner', ['task', 'stage', id, stage, '--reason', `to ${stage}`]);
      expect(moved.code, moved.err).toBe(0);
      should(moved.out).match(new RegExp(`&${id} is at ${stage}`, 'u'));
    }
    const task = await shown(id);
    should(task.work?.stage).equal('built');
    should(task.lane).equal('built');
  });

  it('should say first that no file changes yet, and take the command it prints for work of minutes', async () => {
    const id = await newTask('Porch lamp', 'Make the porch lamp warmer.', 'the owner');

    const triaged = await daemon.fy('owner', ['task', 'triage', id, ...FLAGS]);
    expect(triaged.code, triaged.err).toBe(0);
    should(triaged.out).startWith('Change no file yet. The plan comes first; ');
    const again = /triage it again as tiny: `fy ([^`]+)`/u.exec(triaged.out)?.[1] ?? '';
    should(again).equal(`task triage ${id} --kind make --size tiny --risk low`);

    // The command as it is printed: from small to tiny, still at triage, and it goes straight to work.
    const tiny = await daemon.fy('owner', again.split(' '));
    expect(tiny.code, tiny.err).toBe(0);
    should(tiny.out).containEql(`&${id} triaged — tiny, low risk and clear: it is at work`);
    should((await shown(id)).work).containEql({ kind: 'make', stage: 'work' });
  });

  it('should let a ferret call a colour tiny, and hold it to a plan for the sign-in, with one item that says why', async () => {
    const TINY = ['--kind', 'make', '--size', 'tiny', '--risk', 'low', '--loop', 'no', '--loop-why', 'one line'];
    const lamp = await newTask('Porch colour', 'Make the porch lamp blue.', 'the owner');
    const begun = await daemon.fy('f1', ['task', 'triage', lamp, ...TINY]);
    expect(begun.code, begun.err).toBe(0);
    should((await shown(lamp)).work?.stage).equal('work');

    const id = await newTask('Garden guests', 'Keep my guests signed in for a month.', 'the owner');
    const refused = await daemon.fy('f1', ['task', 'triage', id, ...TINY]);
    expect(refused.code).not.toBe(0);
    should(refused.err).containEql(
      `&${id} is about the sign-in ("signed in"), which always gets a plan first and a second look`,
    );
    should((await shown(id)).work?.stage).equal('triage');

    // The command as it is printed, with its one line filled in.
    const said = /run `fy ([^`]+) --loop-why "<one line>"`/u.exec(refused.err)?.[1] ?? '';
    const taken = await daemon.fy('f1', [...said.split(' '), '--loop-why', 'it lets people in']);
    expect(taken.code, taken.err).toBe(0);
    const moved = await daemon.fy('f1', ['task', 'stage', id, 'spec', '--reason', 'triaged']);
    expect(moved.code, moved.err).toBe(0);
    await planned(id, 'f1');
    should((await shown(id)).work?.stage).equal('spec');

    const items = await daemon.fy('owner', ['agenda', 'ls', '--ferret', 'f1']);
    const ours = items.out.split('\n').filter(line => line.includes('Approve the plan'));
    expect(ours, items.out).toHaveLength(1);
    const item = await daemon.fy('owner', ['agenda', 'show', /A\d+/u.exec(ours[0] ?? '')?.[0] ?? '']);
    should(item.out).containEql(
      'This is about the sign-in, so I show you the plan first, and another ferret checks it.',
    );
  });

  it('should refuse what the rules refuse, in a sentence with its code, and leave the task where it was', async () => {
    const id = await newTask('Second thing', 'Do the second thing.');

    const early = await daemon.fy('owner', ['task', 'stage', id, 'spec']);
    should(early.code).equal(1);
    should(early.err).match(/has no triage record: write it first \(fy task triage\)/u);

    await daemon.fy('owner', ['task', 'triage', id, ...FLAGS]);
    const failed = await daemon.fy('owner', ['task', 'stage', id, 'failed']);
    should(failed.code).equal(1);
    should(failed.err).match(/only by the scheduler.*\(invalid\)/u);
    const jump = await daemon.fy('owner', ['task', 'stage', id, 'done']);
    should(jump.code).equal(1);
    should(jump.err).match(/no-such-move/u);
    should((await shown(id)).work?.stage).equal('triage');
  });

  it('should make the mitigation of an emergency and hold the parent behind it', async () => {
    const id = await newTask('Login is down', 'Login is down for everyone.');

    const triaged = await daemon.fy('owner', ['task', 'triage', id, ...FLAGS, '--emergency']);
    expect(triaged.code, triaged.err).toBe(0);
    const child = /made &(F\d+)/u.exec(triaged.out)?.[1] ?? '';
    should(child).match(/^F\d+$/u);
    should((await shown(child)).work).containEql({ kind: 'act', stage: 'triage' });
    should((await shown(id)).dependsOn.map(each => each.task.id)).eql([child]);

    // The emergency does not leave triage while its mitigation is open, even though a dependency edge exists.
    const early = await daemon.fy('owner', ['task', 'stage', id, 'spec']);
    should(early.code).equal(1);
    should(early.err).match(/does not leave triage until its mitigation .*\(blocked-by\)/u);
    should((await shown(id)).work?.stage).equal('triage');

    // Finish the mitigation (an act: triage, spec, work, done), then the parent moves on.
    expect((await daemon.fy('owner', ['task', 'triage', child, ...FLAGS])).code).toBe(0);
    expect((await daemon.fy('owner', ['task', 'stage', child, 'spec'])).code).toBe(0);
    await approved(child);
    expect((await daemon.fy('owner', ['task', 'stage', child, 'done'])).code).toBe(0);
    should((await shown(child)).work).containEql({ kind: 'act', stage: 'done' });
    expect((await daemon.fy('owner', ['task', 'stage', id, 'spec'])).code).toBe(0);
    await approved(id);
    should((await shown(id)).work?.stage).equal('work');
  });
});
