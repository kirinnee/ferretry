/**
 * THE WORDS A LEAD FERRET READS, IN EVERY COMBINATION of the plugins agenda, board (tasks), topics and loops: put together by the
 * kernel's own `buildSnapshot` from the REAL manifests and files, as `fyd` does at its boot. Loops needs tasks, so it is only
 * tried with them.
 * What is held: no text speaks of a plugin that is off, nothing stands twice, and all of it stays short.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSnapshot } from '../../../packages/core/kernel/host/snapshot.ts';
import { buildModel } from '../registries.ts';

const root = join(import.meta.dir, '..', '..', '..');

/** The parts about the owner and the work: what the limit below counts. The other texts (jobs, sign-ins …) are their own. */
const WORK_PARTS = [
  'asks',
  'agenda-topics',
  'topics',
  'topics-chat',
  'writing',
  'notify',
  'board',
  'tasks-agenda',
  'tasks-chat',
  'tasks-topics',
  'loops',
];
/** What all of them together were on 25 Dec 2026, before the texts were cut by plugin. A new rule folds an old one first. */
const LIMIT = 10_118;

const WITHOUT_TOPICS = [
  { on: ['agenda', 'board', 'loops'] },
  { on: ['agenda', 'board'] },
  { on: ['board', 'loops'] },
  { on: ['agenda'] },
  { on: ['board'] },
  { on: [] },
] as const satisfies readonly { readonly on: readonly string[] }[];
const COMBINATIONS: readonly { readonly on: readonly string[] }[] = WITHOUT_TOPICS.flatMap(({ on }) => [
  { on: [...on, 'topics'] },
  { on },
]);
const SWITCHED = ['agenda', 'board', 'loops', 'topics'] as const;

/** Words that belong to one plugin; none may stand in a text while it is off. */
const WORDS: Readonly<Record<(typeof SWITCHED)[number], RegExp>> = {
  agenda: /\bagenda\b|\b(?:an|the|its|open|one) items?\b|got-it/iu,
  board: /\btasks?\b|&F<n>|\bfy board\b|\btriage\b|\bspec\b/iu,
  loops: /\bloops?\b|\brounds\b|\bwatch(?:es)?\b(?!-style)|\bfy (?:round|watch|loop)\b/iu,
  topics: /\btopics?\b|\bnewTopic\b/iu,
};

describe('the texts a lead ferret reads', async () => {
  const model = await buildModel(root);
  const textOf = (plugin: string, path: string): string =>
    readFileSync(join(model.ws.byId(plugin)?.dir ?? '', path), 'utf8');
  const partsWith = (on: readonly string[]) =>
    buildSnapshot(
      model.loaded
        .map(each => each.manifest)
        .filter(({ id }) => !(SWITCHED as readonly string[]).includes(id) || on.includes(id)),
      [],
      textOf,
    ).instructions.filter(({ when }) => when.role !== 'helper');

  for (const { on } of COMBINATIONS) {
    const name = on.length === 0 ? 'none of them' : on.join(' + ');
    const off = SWITCHED.filter(id => !on.includes(id));

    test(`${name}: no text speaks of what is off`, () => {
      for (const part of partsWith(on))
        for (const id of off)
          expect([part.plugin, part.id, WORDS[id].exec(part.text)?.[0]]).toEqual([part.plugin, part.id, undefined]);
    });

    // The owner, 25 Dec 2026: "when agenda goes on, convert all notifications to agenda".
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

    test(`${name}: exactly one text says where the owner reads`, () => {
      const where = partsWith(on).filter(part => /^## The owner reads /mu.test(part.text));
      expect(where.map(part => part.text.split('\n')[0])).toEqual([
        on.includes('agenda') ? '## The owner reads only the agenda' : '## The owner reads this chat',
      ]);
    });
  }
});
