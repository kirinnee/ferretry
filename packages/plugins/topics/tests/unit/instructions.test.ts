import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

/** The words Topics gives a lead (`instructions/*.md`); how they stack with the other plugins' is held in `scripts/gen/tests/ferret-texts.test.ts`. */
const textOf = (name: string): string =>
  readFileSync(new URL(`../../instructions/${name}.md`, import.meta.url), 'utf8');
const TOPICS = textOf('topics');
const TOGETHER = textOf('agenda-topics');

describe('the Topics instructions', () => {
  test('are for leads only, and the one about items is given only where the agenda runs', () => {
    expect(manifest.instructions).toEqual([
      { id: 'agenda-topics', text: 'instructions/agenda-topics.md', when: { role: 'lead', withPlugin: 'agenda' } },
      { id: 'topics', text: 'instructions/topics.md', when: { role: 'lead' } },
    ]);
  });

  test('a topic keeps what stays true, its headers are one short line, and it is split only on a yes', () => {
    for (const word of [
      'facts, decisions and open questions',
      '`premise` and `context` are headers: one short line each, never the news.',
      '`fy topic new --file t.yaml`',
      '`fy topic put A12 --file t.yaml`',
      "only on the owner's yes",
    ])
      expect(TOPICS).toContain(word);
  });

  test('the text for both says that an item names its topic', () => {
    for (const word of ['`topic: A12`', '`newTopic: "<title>"`', '`newTopic: "Small questions"`'])
      expect(TOGETHER).toContain(word);
  });

  test('every command the texts name is a verb of Asks or of Topics', () => {
    const at = new URL('../../../../core/asks/manifest/actions/', import.meta.url);
    const verbs = readdirSync(at)
      .filter(name => name.endsWith('.ts'))
      .flatMap(name => [...readFileSync(new URL(name, at), 'utf8').matchAll(/verb\('([a-z]+ [a-z-]+)/gu)])
      .map(match => match[1]);
    // Topics' own verbs are declared in its manifest, one `verb('topic …` each.
    verbs.push(
      ...[
        ...readFileSync(new URL('../../manifest.ts', import.meta.url), 'utf8').matchAll(/verb\('([a-z]+ [a-z-]+)/gu),
      ].map(match => match[1]),
    );
    const named = [...`${TOPICS}${TOGETHER}`.matchAll(/`fy ([a-z]+ [a-z-]+)/gu)].map(match => match[1]);
    expect(named.length).toBeGreaterThan(3);
    expect(named.filter(command => !verbs.includes(command))).toEqual([]);
  });
});
