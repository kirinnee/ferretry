import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OpenQuestions } from '../../../core/asks/contract/v2/questions.ts';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * TASKS AND THE AGENDA, EACH WITHOUT THE OTHER, on a real daemon with the real `fy`. Tasks on and the agenda off: a plan still waits for the
 * owner's yes, he finds it, and his press is the yes. The way back: what waits is on the agenda once it is on. Tasks off: an item is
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

const waiting = async (task: string): Promise<OpenQuestions['questions']> => {
  const read = await daemon.call('GET', `/v1/questions?task=${task}`);
  expect(read.status, read.text).toBe(200);
  return (JSON.parse(read.text) as OpenQuestions).questions;
};

/** A task of the owner's, planned by its ferret: its plan waits for the owner's yes. */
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

  it('agenda off: the plan waits where the owner finds it, and his press is the yes', async () => {
    const id = await planned('Warm the porch lamp');
    expect(await stageOf(id)).toBe('spec');

    const [question, ...more] = await waiting(id);
    expect(more).toEqual([]);
    const action = question?.read.action;
    const yes = action?.type === 'choice' ? action.options.find(option => option.id === 'approve') : undefined;
    expect(yes, JSON.stringify(action)).toBeDefined();
    const pressed = await daemon.call(
      'POST',
      `/v1/agendas/${question?.read.id ?? ''}/answer`,
      { etag: question?.read.etag, reply: { type: 'choice', choice: yes?.id } },
      { 'x-fy-request-id': 'press-1' },
    );
    expect(pressed.status, pressed.text).toBe(200);
    expect(await stageOf(id)).toBe('work');
    expect(await waiting(id)).toEqual([]);
  });

  it('the way back: a plan that waited while the agenda was off is there when it is on, and is answered there', async () => {
    later = await planned('Oil the garden gate');
    const [before] = await waiting(later);
    expect(before).toBeDefined();

    await owner(['plugin', 'on', 'agenda']);
    const shown = await daemon.call('GET', `/v1/agendas/${before?.read.id ?? ''}`);
    expect(shown.status, shown.text).toBe(200);
    expect(shown.text).toContain('Oil the garden gate');
    const [after] = await waiting(later);
    expect(after?.read.id).toBe(before?.read.id as never);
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
