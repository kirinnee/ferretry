/**
 * THE WORDS A LEAD FERRET READS, IN EVERY COMBINATION of the plugins agenda, board (tasks), topics, watches (`loops`) and loops (`rounds`): put together by the
 * kernel's own `buildSnapshot` from the REAL manifests and files, as `fyd` does at its boot. Watches and loops need tasks, so
 * they are only tried with them.
 * What is held: no text speaks of a plugin that is off, nothing stands twice, and all of it stays short.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSnapshot } from '../../../packages/core/kernel/host/snapshot.ts';
import { buildGraph } from '../lib/graph.ts';
import { buildModel } from '../registries.ts';

const root = join(import.meta.dir, '..', '..', '..');

/** The parts about the owner and the work: what the limit below counts. The other texts (jobs, sign-ins …) are their own. */
const WORK_PARTS = [
  'asks',
  'work',
  'agenda',
  'agenda-topics',
  'topics',
  'topics-chat',
  'writing',
  'notify',
  'board',
  'tasks-agenda',
  'tasks-chat',
  'tasks-topics',
  'watches',
  'loops',
];
/**
 * What all of them together were on 25 Dec 2026, before the texts were cut by plugin (10,118), and 932 for two things the owner asked for on
 * 26 Dec 2026: what a `context` is, with a bad and a good one, and that a topic is read whole and written anew. How work goes (27 Dec 2026) folded
 * into that, but for 700: a ferret decides what the owner's feedback changes, and says when a job is hard to undo, and an answer stands where it was asked. One thing in
 * one place (29 Dec 2026) is 900 more: look for a like one first, and join two for one thing, with the command for an item, a topic and a task;
 * the "noted" item beside an open one and the last look of a turn folded into it.
 * A new rule folds an old one first.
 */
const LIMIT = 12_650;

const WITHOUT_TOPICS = [
  { on: ['agenda', 'board', 'loops', 'rounds'] },
  { on: ['agenda', 'board', 'loops'] },
  { on: ['agenda', 'board'] },
  { on: ['board', 'loops', 'rounds'] },
  { on: ['board', 'loops'] },
  { on: ['agenda'] },
  { on: ['board'] },
  { on: [] },
] as const satisfies readonly { readonly on: readonly string[] }[];
const COMBINATIONS: readonly { readonly on: readonly string[] }[] = WITHOUT_TOPICS.flatMap(({ on }) => [
  { on: [...on, 'topics'] },
  { on },
]);
const SWITCHED = ['agenda', 'board', 'loops', 'rounds', 'topics'] as const;

/** Words that belong to one plugin (a Watch, with its capital, is a type of task: Board's; the watch that runs is Loops'); none may stand in a text while it is off. */
const WORDS: Readonly<Record<(typeof SWITCHED)[number], RegExp>> = {
  agenda: /\bagenda\b|\b(?:an|the|its|open|one) items?\b|got-it/iu,
  board: /\btasks?\b|&F\d|\bfy board\b|\btriage\b|\bspec\b/iu,
  // The plugin `loops` runs the watches; loops themselves are the plugin `rounds`.
  loops: /\b[Aa] watch\b|\bwatches\b|\bfy watch\b/u,
  rounds: /\b[Ll]oops?\b|\b[Rr]ounds\b|\bfy (?:round|loop)\b/u,
  topics: /\btopics?\b|\bnewTopic\b/iu,
};

describe('the texts a lead ferret reads', async () => {
  const model = await buildModel(root);
  const textOf = (plugin: string, path: string): string =>
    readFileSync(join(model.ws.byId(plugin)?.dir ?? '', path), 'utf8');
  // In the order they start (`fyd` gives the texts in that order), which is not the order of their names.
  const partsWith = (on: readonly string[], background = false, reader: 'lead' | 'helper' = 'lead') => {
    const { order, manifests } = buildGraph(
      model.loaded.filter(({ id }) => !(SWITCHED as readonly string[]).includes(id) || on.includes(id)),
    );
    const started = (order ?? []).flatMap(id => manifests.get(id) ?? []);
    return buildSnapshot(started, [], textOf).instructions.filter(
      ({ when }) => [undefined, 'any', reader].includes(when.role) && (when.background ?? background) === background,
    );
  };

  for (const { on } of COMBINATIONS) {
    const name = on.length === 0 ? 'none of them' : on.join(' + ');
    const off = SWITCHED.filter(id => !on.includes(id));

    test(`${name}: no text speaks of what is off`, () => {
      for (const part of partsWith(on))
        for (const id of off)
          expect([part.plugin, part.id, WORDS[id].exec(part.text)?.[0]]).toEqual([part.plugin, part.id, undefined]);
    });

    // With the agenda on a notice becomes an agenda item, so the notice text is taught only while the agenda is off.
    test(`${name}: a notice is taught only while the agenda is off`, () => {
      const taught = partsWith(on).filter(part => part.text.includes('fy notify'));
      expect(taught.map(part => part.id)).toEqual((on as readonly string[]).includes('agenda') ? [] : ['notify']);
    });

    test(`${name}: each part and each line stands once, and the whole is at most ${String(LIMIT)} characters`, () => {
      const parts = partsWith(on);
      const ids = parts.map(part => part.id);
      expect(ids.filter((id, at) => ids.indexOf(id) !== at)).toEqual([]);
      const lines = parts.flatMap(part => part.text.split('\n')).filter(line => line.trim().length > 30);
      expect(lines.filter((line, at) => lines.indexOf(line) !== at)).toEqual([]);
      const work = parts.filter(part => WORK_PARTS.includes(part.id));
      expect(work.reduce((sum, part) => sum + part.text.length, 0)).toBeLessThanOrEqual(LIMIT);
    });

    // Every other text says "ask the owner": a ferret has read where before that. Asks starts before every plugin, the Agenda does not.
    test(`${name}: where the owner reads is the first text of all`, () => {
      expect(partsWith(on)[0]?.id).toBe(on.includes('agenda') ? 'agenda' : 'asks');
    });

    // Every ferret reads it, a helper too, the board on or off.
    test(`${name}: how work goes is the first text about work, once, for a lead, in the background and for a helper`, () => {
      const heads = (parts: readonly { readonly text: string }[]) =>
        parts.flatMap(({ text }, at) => (text.startsWith('## How work goes here\n') ? [at] : []));
      expect(heads(partsWith(on))).toEqual([1]);
      expect(heads(partsWith(on, true))).toHaveLength(1);
      expect(heads(partsWith(on, false, 'helper'))).toEqual([0]);
    });

    test(`${name}: exactly one text says where the owner reads`, () => {
      const where = partsWith(on).filter(part => /^## The owner reads /mu.test(part.text));
      expect(where.map(part => part.text.split('\n')[0])).toEqual([
        on.includes('agenda') ? '## The owner reads only the agenda' : '## The owner reads this chat',
      ]);
    });
  }

  // One that works in the background never raises an agenda item, so it reads nothing of the agenda.
  test('one that works in the background reads nothing of the agenda, and is told where a question of its own belongs', () => {
    for (const { on } of COMBINATIONS) {
      const parts = partsWith(on, true);
      for (const { id, text } of parts) expect([id, WORDS.agenda.exec(text)?.[0]]).toEqual([id, undefined]);
      expect(parts.filter(({ id }) => id === 'background').map(({ text }) => text.split('\n')[0])).toEqual([
        '## You work in the background',
      ]);
    }
  });

  test('the owner is asked for the same things on the agenda and in the chat', () => {
    for (const on of [['agenda'], []]) {
      const where = partsWith(on).find(part => /^## The owner reads /mu.test(part.text))?.text;
      for (const same of ['Decide yourself what you can', 'money, a limit they set, anything hard to undo'])
        expect(where).toContain(same);
    }
  });
});
