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

  // Triage, as the text spells it: a no that blocks nothing (its spec answers it), and all clear.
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

  // The first command of all: a wish gets its task and its triage in one step, and its line names the task. The board is on, as the text says.
  const on = await fy('owner', ['board', 'on', '--project', 'unfiled']);
  expect(on.code, on.err).toBe(0);
  const born = await fy('fx-lead', [
    ...['task', 'triage', '--new', '--kind', 'discovery', '--size', 'small', '--risk', 'low'],
    ...['--title', 'Slow Badge', '--ask', 'why is the badge so slow'],
  ]);
  expect(born.code, born.err).toBe(0);
  expect(born.out).toMatch(/&F\d+/u);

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
  const sized = ['--kind', 'make', '--size', 'small', '--risk', 'low'];
  const named = await fy('fx-lead', ['task', 'triage', wishId, ...sized, '--title', 'Search finds counts']);
  expect(named.code, named.err).toBe(0);
  expect(named.out).not.toContain('The title stays');
  const planned = await fy('fx-lead', ['task', 'spec', wishId, '--file', file]);
  expect(planned.code, planned.err).toBe(0);
  // The wish came with no topic, so the Board put it on one of its own: the item is there, not in the ferret's list.
  const asked = await fy('owner', ['task', 'show', wishId, '--json']);
  const { topic } = (asked.json as { task: { work: { topic: { id: string } } } }).task.work;
  expect((await daemon.call('GET', `/v1/agendas?topic=${topic.id}`)).text).toContain(
    'Approve the spec: Search finds counts',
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

/** The Loops commands the text names (`round start`, `round show`, `watch start`): they parse and reach a check with Loops on, and say Loops is off with it off; `watch start` works either way. */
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
  for (const ran of [start, show, watch]) expect(ran.err).not.toMatch(USAGE);
  for (const ran of [start, show]) if (!loops) expect(ran.err).toContain('Loops are turned off');
  // Watches are on by themselves, also with loops off: this one waits for the owner's yes.
  expect(watch.err + watch.out).not.toMatch(/turned off/iu);
  if (loops) await aTaskNamesNoLoop(fy, scratch);
  return transcript;
}

/** Loops on: a tiny wish of the owner's, whose plan is taken with no second word of theirs. A task is just a task: the answer names no loop to start. */
async function aTaskNamesNoLoop(fy: RealDaemon['fy'], scratch: string): Promise<void> {
  const made = await fy('owner', [
    'task',
    'new',
    'Badge corner',
    '--kind',
    'chore',
    '--ask',
    'Round the corner of the badge.',
    '--ask-source',
    'the owner',
    '--assignee',
    'fx-lead',
    '--json',
  ]);
  expect(made.code, made.err).toBe(0);
  const id = (made.json as { task: { id: string } }).task.id;
  const sized = ['--kind', 'make', '--size', 'tiny', '--risk', 'low'];
  expect((await fy('fx-lead', ['task', 'triage', id, ...sized])).code).toBe(0);
  expect((await fy('fx-lead', ['task', 'stage', id, 'spec', '--reason', 'triaged'])).code).toBe(0);
  const template = await fy('fx-lead', ['task', 'spec', '--template', 'make']);
  const file = join(scratch, 'corner.md');
  // Nothing new is decided in it: a new decision is the owner's to say yes to, and the plan would wait for that.
  const formed: Readonly<Record<string, string>> = {
    ...FORMED,
    // Written the way a ferret writes it, with no goal named: the Board puts it in order.
    '## Done when': '- the corner is round',
    '## Built check': '- run: bun test',
    '## Decisions': '- as it was [rule]',
  };
  await writeFile(
    file,
    template.out
      .split('\n')
      .flatMap(line => (line.startsWith('## ') ? [line, formed[line] ?? 'said', ''] : [line]))
      .join('\n'),
  );
  const taken = await fy('fx-lead', ['task', 'spec', id, '--file', file]);
  expect(taken.code, taken.err + taken.out).toBe(0);
  expect(taken.out).toContain('approved (it needed no yes) — the task is at work');
  expect(taken.out).not.toMatch(LOOP_WORDS);
  // Somebody wants a loop after all: it reads the very plan that was taken, so nobody is asked for a second yes. Only the folder is wrong here, on purpose: no ferret is started.
  const roles = ['--builder', 'build', '--reviewer', 'check'];
  const start = await fy('fx-lead', ['round', 'start', id, '--folder', scratch, ...roles]);
  expect(start.code).not.toBe(0);
  expect(start.err).toContain("'s work folder or inside it");
  expect(start.err).not.toMatch(/Done when|Built check|proves|spec/u);
}

/** The words of a loop, a round or a second look, as a ferret or the owner would read them. */
const LOOP_WORDS = /\bloops?\b|\brounds?\b|another ferret|nobody else|second look|\breview/iu;

/**
 * WITH LOOPS OFF NO WORD OF IT REACHES A FERRET OR THE OWNER: the help, a triage, the plan's item, a wish of one of the
 * four kinds that always get a plan (here money), a tiny task to its end. An item's own turns are called rounds too: those keys are taken out first.
 */
export async function noWordOfLoops(daemon: RealDaemon, scratch: string): Promise<void> {
  const lead = async (...args: string[]) => await daemon.fy('fx-lead', args);
  const clean = (what: string, ran: { readonly out: string; readonly err: string; readonly code: number }) => {
    const said = (ran.out + ran.err)
      .split('\n')
      .filter(line => !line.includes('package.json') && !line.includes('devDependencies'))
      .join('\n');
    expect(said, what).not.toMatch(LOOP_WORDS);
    expect(ran.code, `${what}: ${said}`).toBe(0);
  };
  const wish = async (title: string, ask: string): Promise<string> => {
    const flags = ['--kind', 'feature', '--ask', ask, '--ask-source', 'the owner', '--assignee', 'fx-lead', '--json'];
    const made = await daemon.fy('owner', ['task', 'new', title, ...flags]);
    expect(made.code, made.err).toBe(0);
    return (made.json as { task: { id: string } }).task.id;
  };
  const sized = (size: string, risk: string) => ['--kind', 'make', '--size', size, '--risk', risk];
  /** The item that asks the owner about this task's plan, as his page reads it. */
  const itemOf = async (id: string, title: string): Promise<string> => {
    const shown = (await daemon.fy('owner', ['task', 'show', id, '--json'])).json as {
      task: { work: { topic: { id: string } } };
    };
    const list = await daemon.call('GET', `/v1/agendas?topic=${shown.task.work.topic.id}`);
    const rows = (JSON.parse(list.text) as { agendas: { id: string; title: string }[] }).agendas;
    const row = rows.find(each => each.title === `Approve the spec: ${title}`);
    expect(row, JSON.stringify(rows.map(each => each.title))).toBeDefined();
    const read = await daemon.call('GET', `/v1/agendas/${row?.id ?? ''}`);
    return read.text.replaceAll(/"rounds?":/gu, '"turns":');
  };
  const planned = async (id: string, title: string): Promise<string> => {
    clean('to its spec', await lead('task', 'stage', id, 'spec', '--reason', 'triaged'));
    const template = await lead('task', 'spec', '--template', 'make');
    const said: Readonly<Record<string, string>> = {
      '## Done when': '- G1: it is so',
      '## Built check': '- run: bun test (proves G1)',
      '## Fits with the open work': 'nothing fits: it stands alone',
    };
    const file = join(scratch, `plan-${id}.md`);
    const lines = template.out.split('\n');
    await writeFile(
      file,
      lines.flatMap(line => (line.startsWith('## ') ? [line, said[line] ?? 'said', ''] : [line])).join('\n'),
    );
    clean('the plan', await lead('task', 'spec', id, '--file', file));
    const item = await itemOf(id, title);
    expect(item).toContain('Work starts.');
    expect(item).not.toMatch(/\bloops?\b|another ferret|Rounds stop|second look/iu);
    return item;
  };

  for (const help of [['task'], ['task', 'triage'], ['task', 'spec']]) {
    const ran = await lead(...help, '--help');
    expect(ran.out + ran.err).not.toMatch(/--loop|\bloops?\b|\brounds\b/iu);
    expect(ran.code).toBe(0);
  }
  const all = (await lead('--help')).out;
  expect(all).not.toMatch(/^ +(?:round|loop) \w+|task loop/mu);
  // Watches have a switch of their own and are on: their verbs are listed.
  expect(all).toMatch(/^ +watch start\b/mu);

  // A small one: no answer is asked for.
  const small = await wish('Kitchen clock', 'Make the kitchen clock green.');
  clean('triage', await lead('task', 'triage', small, ...sized('small', 'low')));
  // An old word, typed from memory: refused with the whole new line, and the task is as it was.
  const before = await daemon.fy('owner', ['task', 'show', small, '--json']);
  const old = await lead('task', 'triage', small, ...sized('large', 'high'), '--loop', 'yes', '--loop-why', 'it hurts');
  expect(old.code).toBe(2);
  expect(old.err).toContain(`Type: fy task triage ${small} --kind make --size large --risk high`);
  expect((await lead('task', 'loop', small, 'yes', '--why', 'it hurts')).code).toBe(2);
  expect((await daemon.fy('owner', ['task', 'show', small, '--json'])).out).toBe(before.out);
  await planned(small, 'Kitchen clock');
  clean('the task', await daemon.fy('owner', ['task', 'show', small]));

  // Money: never tiny, a plan and the owner's yes, and no promise of a second ferret.
  const paid = await wish('Small plan', 'Raise the price of the small plan from 5 to 6 dollars.');
  const refused = await lead('task', 'triage', paid, ...sized('tiny', 'low'));
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain('is about money');
  expect(refused.err).not.toMatch(/--loop|second look|another ferret/iu);
  clean('money', await lead('task', 'triage', paid, ...sized('small', 'medium')));
  expect(await planned(paid, 'Small plan')).toContain('This is about money, so I show you the plan first.');

  // A tiny one goes straight to work, and its end asks nothing about a loop.
  const tiny = await wish('Garden gate', 'Write garden gate with two words.');
  const work = await lead('task', 'triage', tiny, ...sized('tiny', 'low'));
  expect(work.out).toContain('it is at work');
  expect(work.out).not.toContain('..');
  expect(work.out).not.toMatch(/\bloops?\b|\brounds\b/iu);
  clean('built', await lead('task', 'stage', tiny, 'built', '--reason', 'checked'));
}
