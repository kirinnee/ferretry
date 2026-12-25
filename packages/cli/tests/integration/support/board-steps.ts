import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'bun:test';
import type { RealDaemon } from './real-daemon.ts';

/**
 * THE STEPS THE BOARD INSTRUCTION GIVES A LEAD (`instructions/board.md`, "From a wish to work"), run once by the real `fy` against a real
 * `fyd` on a made-up task, spelled as the text spells them. Shared by the two files that boot a daemon (the Board commands; the Loops commands on and off) so each stays
 * under the 30 s a test file may take (about 16 s and 2 x 7 s). A command may stop at its own first refusal; what is proved is that the words parse and reach the
 * right check, never a usage error.
 */

const USAGE = /unknown (option|command|verb)|usage:|required option|missing required/iu;

/** The two sections the rounds read, in the form they read: a goal with its number, and a command that proves it. */
const FORMED: Readonly<Record<string, string>> = {
  '## Done when': '- G1: the badge is green',
  '## Built check': '- run: bun test (proves G1)',
  '## Fits with the open work': 'nothing fits: a badge of its own',
};

/** The Board commands the text gives a lead, in the order it gives them (no Loops command: those are in `loopSteps`). */
export async function boardSteps(daemon: RealDaemon, scratch: string): Promise<string[]> {
  const transcript: string[] = [];
  const fy = async (actor: string, args: string[]) => {
    const ran = await daemon.fy(actor, args);
    transcript.push(
      `$ fy ${args.join(' ').replaceAll(scratch, '<dir>')}   (exit ${String(ran.code)})\n${(ran.out + ran.err).trimEnd().slice(0, 600)}`,
    );
    return ran;
  };
  const made = await fy('owner', [
    'task',
    'new',
    'Badge colour',
    '--kind',
    'feature',
    '--ask',
    'Make the badge green.',
    '--ask-source',
    'https://example.test/chat/1',
    '--assignee',
    'fx-lead',
    '--json',
  ]);
  expect(made.code, made.err).toBe(0);
  const id = (made.json as { task: { id: string } }).task.id;

  // Triage, as the text spells it: a no with its discovery, and all clear.
  const triaged = await fy('owner', [
    'task',
    'triage',
    id,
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
    '--no',
    'placeKnown',
    '--discovery',
    'investigation',
  ]);
  expect(triaged.code, triaged.err).toBe(0);
  const clear = await fy('owner', [
    'task',
    'triage',
    id,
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
    '--title',
    'Another name',
  ]);
  expect(clear.code, clear.err).toBe(0);
  expect(clear.out).toContain('The title stays "Badge colour"');

  // Spec: move the task to the spec stage, print the template, fill it in, write it.
  const staged = await fy('owner', ['task', 'stage', id, 'spec', '--reason', 'triaged']);
  expect(staged.code, staged.err).toBe(0);
  const template = await fy('owner', ['task', 'spec', '--template', 'make']);
  expect(template.code, template.err).toBe(0);
  const file = join(scratch, 's.md');
  await writeFile(
    file,
    template.out
      .split('\n')
      .flatMap(line => (line.startsWith('## ') ? [line, FORMED[line] ?? 'said', ''] : [line]))
      .join('\n'),
  );
  const spec = await fy('owner', ['task', 'spec', id, '--file', file]);
  expect(spec.code, spec.err).toBe(0);

  // A wish whose title the Board cut from its first words: the lead names it with the triage, and the owner's item says that name.
  const wish = await fy('owner', [
    'task',
    'new',
    'I Would Like to Type',
    '--kind',
    'feature',
    '--ask',
    'I would like to type pebble count into the search box and find that note.',
    '--ask-source',
    'https://example.test/chat/4',
    '--assignee',
    'fx-lead',
    '--json',
  ]);
  expect(wish.code, wish.err).toBe(0);
  const wishId = (wish.json as { task: { id: string } }).task.id;
  const sized = ['--kind', 'make', '--size', 'small', '--risk', 'low', '--loop', 'no', '--loop-why', 'easy to see'];
  const named = await fy('fx-lead', ['task', 'triage', wishId, ...sized, '--title', 'Search finds counts']);
  expect(named.code, named.err).toBe(0);
  expect(named.out).not.toContain('The title stays');
  expect((await fy('fx-lead', ['task', 'stage', wishId, 'spec', '--reason', 'triaged'])).code).toBe(0);
  const planned = await fy('fx-lead', ['task', 'spec', wishId, '--file', file]);
  expect(planned.code, planned.err).toBe(0);
  // The wish came with no topic, so the Board put it on one of its own: the item is there, not in the ferret's list.
  const asked = await fy('owner', ['task', 'show', wishId, '--json']);
  const { topic } = (asked.json as { task: { work: { topic: { id: string } } } }).task.work;
  expect((await daemon.call('GET', `/v1/agendas?topic=${topic.id}`)).text).toContain(
    'Approve the plan: Search finds counts',
  );

  // The rest of the words the text gives a lead (`## Board: the work behind the agenda`): read the board, read the task whole, rewrite its
  // stale parts and write the document back, wait on another task, block one, make a child under your own task, ask on the owner's yes, keep a
  // task private, and record the result. Each is spelled as the text spells it; what is proved is that it parses and reaches its check.
  const parses = (ran: { err: string; out: string }) => expect(ran.err + ran.out).not.toMatch(USAGE);
  const board = await fy('fx-lead', ['board']);
  parses(board);
  const shown = await fy('owner', ['task', 'show', id, '--yaml']);
  expect(shown.code, shown.err).toBe(0);
  const patchFile = join(scratch, 'f.yaml');
  await writeFile(patchFile, shown.out);
  const patched = await fy('owner', ['task', 'patch', id, '--file', patchFile]);
  parses(patched);
  const second = await fy('owner', [
    'task',
    'new',
    'Badge size',
    '--kind',
    'chore',
    '--ask',
    'Make the badge round.',
    '--ask-source',
    'https://example.test/chat/2',
    '--assignee',
    'fx-lead',
    '--json',
  ]);
  expect(second.code, second.err).toBe(0);
  const otherId = (second.json as { task: { id: string } }).task.id;
  parses(await fy('owner', ['task', 'depend', id, otherId]));
  parses(await fy('owner', ['task', 'block', id, 'waiting on the vendor']));
  const child = [
    'task',
    'new',
    'Badge border',
    '--kind',
    'chore',
    '--ask',
    'Add a border.',
    '--ask-source',
    'https://example.test/chat/3',
  ];
  parses(await fy('fx-lead', [...child, '--parent', id]));
  parses(await fy('fx-lead', [...child, '--approval', 'A1']));
  parses(await fy('fx-lead', [...child, '--private']));

  // The result is recorded last.
  parses(await fy('fx-lead', ['signal', 'done', 'badge colour done']));
  return transcript;
}

/** The Loops commands the text names (`round start`, `round show`, `watch start`): they parse and reach a check with Loops on, and say Loops is off with it off. */
export async function loopSteps(daemon: RealDaemon, loops: boolean, scratch: string): Promise<string[]> {
  const transcript: string[] = [];
  const fy = async (actor: string, args: string[]) => {
    const ran = await daemon.fy(actor, args);
    transcript.push(
      `$ fy ${args.join(' ').replaceAll(scratch, '<dir>')}   (exit ${String(ran.code)})\n${(ran.out + ran.err).trimEnd().slice(0, 600)}`,
    );
    return ran;
  };
  const made = await fy('owner', [
    'task',
    'new',
    'Badge colour',
    '--kind',
    'feature',
    '--ask',
    'Make the badge green.',
    '--ask-source',
    'https://example.test/chat/1',
    '--assignee',
    'fx-lead',
    '--json',
  ]);
  expect(made.code, made.err).toBe(0);
  const id = (made.json as { task: { id: string } }).task.id;

  // Rounds and a watch: the words must parse and reach a check.
  const start = await fy('owner', [
    'round',
    'start',
    id,
    '--folder',
    scratch,
    '--builder',
    'claude-team1',
    '--reviewer',
    'codex-team1',
    '--lead',
    'fx-lead',
  ]);
  const show = await fy('owner', ['round', 'show', id]);
  const watch = await fy('fx-lead', [
    'watch',
    'start',
    id,
    '--probe',
    'command',
    '--target',
    'true',
    '--every',
    '600',
    '--rule',
    'exit-nonzero',
    '--wake',
    'fx-lead',
  ]);
  for (const ran of [start, show, watch]) {
    expect(ran.err).not.toMatch(USAGE);
    if (!loops) expect(ran.err + ran.out).toMatch(/off|not (running|available)|turned off|does not have/iu);
  }
  if (loops) await loopIsNamed(fy, id, scratch);
  return transcript;
}

/** A ferret's own tiny task with a loop, its plan taken with no word of the owner's: the answer names the start of the rounds, by the bare id. */
async function loopIsNamed(fy: RealDaemon['fy'], parent: string, scratch: string): Promise<void> {
  const made = await fy('fx-lead', [
    'task',
    'new',
    'Badge corner',
    '--kind',
    'chore',
    '--ask',
    'Round the corner of the badge.',
    '--ask-source',
    'https://example.test/chat/5',
    '--parent',
    parent,
    '--json',
  ]);
  expect(made.code, made.err).toBe(0);
  const id = (made.json as { task: { id: string } }).task.id;
  const sized = ['--kind', 'make', '--size', 'tiny', '--risk', 'low', '--loop', 'yes', '--loop-why', 'easy to miss'];
  expect((await fy('fx-lead', ['task', 'triage', id, ...sized])).code).toBe(0);
  expect((await fy('fx-lead', ['task', 'stage', id, 'spec', '--reason', 'triaged'])).code).toBe(0);
  const template = await fy('fx-lead', ['task', 'spec', '--template', 'make']);
  const file = join(scratch, 'corner.md');
  // Nothing new is decided in it: a new decision is the owner's to say yes to, and the plan would wait for that.
  const formed: Readonly<Record<string, string>> = { ...FORMED, '## Decisions': '- as it was [rule]' };
  await writeFile(
    file,
    template.out
      .split('\n')
      .flatMap(line => (line.startsWith('## ') ? [line, formed[line] ?? 'said', ''] : [line]))
      .join('\n'),
  );
  const taken = await fy('fx-lead', ['task', 'spec', id, '--file', file]);
  expect(taken.code, taken.err + taken.out).toBe(0);
  expect(taken.out).toContain(`Now start the rounds of &${id} and build nothing yourself: fy round start ${id} `);
}
