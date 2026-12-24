import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE STEPS THE BOARD INSTRUCTION GIVES A LEAD ARE TRUE, end to end and offline: each command it names is run once by the real
 * `fy` against a real `fyd` on a made-up task, spelled as the paragraph spells it (`instructions/board.md`, "The steps, for a
 * lead"). A command may stop at its own first refusal (a round needs a builder that can start, a watch waits for the owner's
 * yes); what is proved is that the words parse and reach the right check, never a usage error. Then the same
 * daemon with Loops switched off: Board's own commands still work, and the Loops ones say Loops is off, which is why the
 * paragraph names no `round` or `watch` command.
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

const USAGE = /unknown (option|command|verb)|usage:|required option|missing required/iu;

async function steps(daemon: RealDaemon, loops: boolean): Promise<string[]> {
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

  // Triage, as the paragraph spells it: all clear; a no with its discovery; a no on noBlockingUnknowns with its blocking assumption.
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
    '--no',
    'placeKnown',
    '--discovery',
    'investigation',
  ]);
  expect(triaged.code, triaged.err).toBe(0);
  const unknown = await fy('owner', [
    'task',
    'triage',
    id,
    '--kind',
    'make',
    '--size',
    'small',
    '--risk',
    'low',
    '--no',
    'noBlockingUnknowns',
    '--discovery',
    'investigation',
    '--assume-blocking',
    'the vendor API limit',
  ]);
  expect(unknown.code, unknown.err).toBe(0);
  // The old spelling the paragraph does NOT use: a no alone is refused (a partly clear task needs discovery).
  const alone = await fy('owner', [
    'task',
    'triage',
    id,
    '--kind',
    'make',
    '--size',
    'small',
    '--risk',
    'low',
    '--no',
    'placeKnown',
  ]);
  expect(alone.code).not.toBe(0);
  const clear = await fy('owner', ['task', 'triage', id, '--kind', 'make', '--size', 'small', '--risk', 'low']);
  expect(clear.code, clear.err).toBe(0);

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
      .flatMap(line => (line.startsWith('## ') ? [line, 'said', ''] : [line]))
      .join('\n'),
  );
  const spec = await fy('owner', ['task', 'spec', id, '--file', file]);
  expect(spec.code, spec.err).toBe(0);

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
  return transcript;
}

describe('the steps of the Board instruction, with the real CLI and a real daemon', () => {
  it('names the commands the paragraph promises', async () => {
    const rule = await readFile(BOARD_RULE, 'utf8');
    const paragraph = rule.trim().split('\n\n').at(-1) ?? '';
    expect(paragraph).toStartWith('The steps, for a lead.');
    for (const word of ['fy task triage F12', 'fy task spec --template make', 'fy task spec F12 --file s.md'])
      expect(paragraph).toContain(word);
  });

  it('runs with Loops on', async () => {
    const daemon = await bootRealDaemon([{ id: 'fx-lead', mode: 'auto' }], {}, { workOn: true });
    try {
      console.log((await steps(daemon, true)).join('\n\n'));
    } finally {
      await daemon.dispose();
    }
  });

  it('runs with Loops off: Board’s commands work and the Loops ones say it is off', async () => {
    const daemon = await bootRealDaemon(
      [{ id: 'fx-lead', mode: 'auto' }],
      {},
      { workOn: 'work: on\nplugins:\n  loops: off\n' },
    );
    try {
      console.log((await steps(daemon, false)).join('\n\n'));
    } finally {
      await daemon.dispose();
    }
  });
});
