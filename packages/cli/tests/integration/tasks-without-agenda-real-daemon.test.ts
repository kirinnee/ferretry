import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OpenQuestions } from '../../../core/asks/contract/v2/questions.ts';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * TASKS AND THE AGENDA, EACH WITHOUT THE OTHER, on a real daemon with the real `fy`. Tasks on and the agenda off: a plan still waits for the
 * owner's yes: its task says so, and the yes is given there. The way back: with the agenda on it waits all the same. Tasks off: an item is
 * raised and found as before.
 */

setDefaultTimeout(240_000);

let daemon: RealDaemon;
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fy-apart-'));
  const workOn = 'work: on\nplugins:\n  agenda: off\n';
  daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }], {}, { workOn, restartable: true });
});
afterAll(async () => {
  await daemon?.dispose();
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
});

const owner = async (args: readonly string[]) => {
  const ran = await daemon.fy('owner', args);
  expect(ran.code, `fy ${args.join(' ')}: ${ran.err}${ran.out}`).toBe(0);
  return ran;
};
const f1 = async (args: readonly string[]) => {
  const ran = await daemon.fy('f1', args);
  expect(ran.code, `fy ${args.join(' ')} (as f1): ${ran.err}${ran.out}`).toBe(0);
  return ran;
};

const PLAN = [
  '## Goal',
  'The lamp is warmer.',
  '## In short',
  'The porch lamp gets a warmer bulb.',
  '## Done when',
  '- G1: the lamp is warmer',
  '## Built check',
  '- run: bun test (proves G1)',
  '## Fits with the open work',
  'nothing fits: a lamp of its own',
].join('\n');

const stageOf = async (id: string): Promise<string | undefined> =>
  ((await owner(['task', 'show', id, '--json'])).json as { task: { work?: { stage: string } } }).task.work?.stage;

const badgesOf = async (id: string): Promise<readonly string[]> =>
  ((await owner(['task', 'show', id, '--json'])).json as { task: { badges: string[] } }).task.badges;

const waiting = async (task: string): Promise<OpenQuestions['questions']> => {
  const read = await daemon.call('GET', `/v1/questions?task=${task}`);
  expect(read.status, read.text).toBe(200);
  return (JSON.parse(read.text) as OpenQuestions).questions;
};

/** A task of the owner's, planned by its ferret. The owner says yes when it is about money, its lead otherwise. */
const planned = async (title: string): Promise<string> => {
  const made = await owner(
    `task new --kind feature --assignee f1 --ask-source https://example.test/chat/1 --json --ask`
      .split(' ')
      .concat(`Please ${title.toLowerCase()}.`, '--title', title),
  );
  const { id } = (made.json as { task: { id: string } }).task;
  await f1(['task', 'triage', id, '--kind', 'make', '--size', 'small', '--risk', 'medium']);
  await f1(['task', 'stage', id, 'spec', '--reason', 'triaged']);
  const file = join(dir, `${id}.md`);
  // The kind's own template, so every heading a plan needs is there; the words under each are ours.
  const template = (await owner(['task', 'spec', '--template', 'make'])).out;
  const words = new Map<string, string>();
  for (const part of PLAN.split('\n## '))
    words.set(`## ${part.replace(/^## /u, '').split('\n')[0]}`, part.split('\n').slice(1).join('\n'));
  await writeFile(
    file,
    template
      .split('\n')
      .flatMap(line => (line.startsWith('## ') ? [line, words.get(line) ?? 'said', ''] : [line]))
      .join('\n'),
  );
  await f1(['task', 'spec', id, '--file', file]);
  return id;
};

describe('tasks and the agenda, each without the other, on a real daemon', () => {
  let later = '';

  it('agenda off: the plan waits on its task, which says that it needs the owner, and the yes is given there', async () => {
    const id = await planned('Charge the guests for the lamp');
    expect(await stageOf(id)).toBe('spec');

    expect(await badgesOf(id)).toContain('needs-you');
    // It is no item of the program's: nothing about it stands anywhere else.
    expect(await waiting(id)).toEqual([]);
    await owner(['task', 'approve', id]);
    expect(await stageOf(id)).toBe('work');
    expect(await badgesOf(id)).not.toContain('needs-you');
  });

  it('agenda off: a plan that is its lead’s to say yes to asks nobody, and names no agenda', async () => {
    const id = await planned('Oil the garden bench');
    expect(await badgesOf(id)).not.toContain('needs-you');
    const again = await f1(['task', 'spec', id, '--file', join(dir, `${id}.md`)]);
    expect(again.out).toContain(`You decide who says yes: say yes yourself (fy task approve ${id})`);
    expect(again.out).not.toContain('fy agenda');
    await f1(['task', 'approve', id]);
    expect(await stageOf(id)).toBe('work');
  });

  it('the way back: a plan that waited while the agenda was off still waits on its task when it is on, and is answered there', async () => {
    later = await planned('Charge the guests for the gate');
    await owner(['plugin', 'on', 'agenda']);
    expect(await badgesOf(later)).toContain('needs-you');
    expect(await stageOf(later)).toBe('spec');
    await owner(['task', 'approve', later]);
    expect(await stageOf(later)).toBe('work');
  });

  it('tasks off: a ferret raises an item and the owner finds it, and no task is spoken of', async () => {
    await owner(['plugin', 'off', 'board']);
    const file = join(dir, 'item.yaml');
    await writeFile(
      file,
      [
        'newTopic: Garden shed',
        'title: Three jobs on the frame',
        'type: todo',
        'overview: [{label: You wanted, text: The frame needs three jobs}]',
        'now: |',
        '  The shed in the garden is being built, one part after the other. Its base stands and the frame comes next. It comes up now because the dry weather ends soon.',
        '',
        '  Tick them as you finish.',
        'tabs: not-needed',
        'steps:',
        '  - id: level',
        '    text: Check the base',
        'after: Then the roof is ordered.',
        '',
      ].join('\n'),
    );
    const added = await f1(['agenda', 'add', '--file', file]);
    expect(`${added.out}${added.err}`).not.toMatch(/\btask\b|\bboard\b/iu);
    // It is among what waits for the owner, on no task.
    const read = await daemon.call('GET', '/v1/questions');
    expect(read.status, read.text).toBe(200);
    const item = (JSON.parse(read.text) as OpenQuestions).questions.find(
      each => each.read.agenda.title === 'Three jobs on the frame',
    );
    expect(item?.read.agenda.links.tasks).toEqual([]);
  });

  it('both on again: the task is where it was', async () => {
    await owner(['plugin', 'on', 'board']);
    expect(await stageOf(later)).toBe('work');
  });
});
