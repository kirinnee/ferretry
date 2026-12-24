import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE STEPS THE BOARD INSTRUCTION GIVES A LEAD ARE TRUE, end to end and offline: each command it names is run once by the real
 * `fy` against a real `fyd` on a made-up task, spelled as the text spells it (`instructions/board.md`, "Board: the work behind
 * the agenda" and "From a wish to work"): `fy board`, `task show --yaml`, `task patch`, `task stage`, `task depend`/`block`,
 * `task triage`, `task spec`, the flags `--parent`, `--approval` and `--private`, and `fy signal done`. A command may stop at
 * its own first refusal (a round needs a builder that can start, a watch waits for the owner's yes); what is proved is that
 * the words parse and reach the right check, never a usage error. Then the same daemon with Loops switched off: Board's own
 * commands still work, and the Loops ones say Loops is off, which is why the text names no `round` or `watch` command.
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

  // Triage, as the text spells it: all clear; a no with its discovery; a no on noBlockingUnknowns with its blocking assumption.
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
  // The old spelling the text does NOT use: a no alone is refused (a partly clear task needs discovery).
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

  // Rounds and a watch: the words must parse and reach a check.
  const start = await fy('owner', [
    'round',
    'start',
    id,
    '--folder',
    scratch,
    '--builder',
    'claude-llm1',
    '--reviewer',
    'codex-llm1',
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
  // The result is recorded last: a finished ferret is no longer asked to start a round or a watch.
  parses(await fy('fx-lead', ['signal', 'done', 'badge colour done']));
  return transcript;
}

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
