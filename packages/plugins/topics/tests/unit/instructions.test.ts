import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

/** The words Topics gives a lead (`instructions/*.md`); how they stack with the other plugins' is held in `scripts/gen/tests/ferret-texts.test.ts`. */
const textOf = (name: string): string =>
  readFileSync(new URL(`../../instructions/${name}.md`, import.meta.url), 'utf8');
const TOPICS = textOf('topics');
const TOGETHER = textOf('agenda-topics');
const BEFORE = textOf('topics-chat');

describe('the Topics instructions', () => {
  test('are for leads only, the one about items only where the agenda runs, the one about the end of a turn only where it does not', () => {
    expect(manifest.instructions).toEqual([
      {
        id: 'agenda-topics',
        text: 'instructions/agenda-topics.md',
        when: { role: 'lead', background: false, withPlugin: 'agenda' },
      },
      { id: 'topics', text: 'instructions/topics.md', when: { role: 'lead' } },
      { id: 'topics-chat', text: 'instructions/topics-chat.md', when: { role: 'lead', withoutPlugin: 'agenda' } },
    ]);
  });

  test('a topic keeps what stays true, its premise is one short line and its context tells somebody new, and it is split only on a yes', () => {
    for (const word of [
      'facts, decisions, open questions. Read `fy topic ls` first; one of yours fits: item on it; else new:',
      // The one that is left says where its subject went.
      'Two topics for one subject: write the older anew with all of both; the first sentence of the other says "Now in #T12"',
      '`premise`: one short line. `context`: 2 to 3 short sentences for somebody who knows NOTHING of it. Never the news.',
      '`fy topic new --file t.yaml` with `title, goal, premise, context,',
      '`goal`: what it is for, one sentence, or none.',
      '`fy topic put T12 --file t.yaml`',
      // The owner, 26 Dec 2026: "topics should be read in full and re-written, like a contiunously updated report".
      'a report that is true today, never a list of additions',
      'read it WHOLE, every page, and write it anew',
      '`type: status`; its first sentence (at most 90 characters) says where it stands',
      'What the owner decided, and their own words, may move but never go.',
      'In a text `#T12`, in a command `T12`: a shell, and unquoted YAML, drops all from `#`',
      "only on the owner's yes",
    ])
      expect(TOPICS).toContain(word);
  });

  // A real try with only topics on: a wish for later was quoted in the chat and written nowhere.
  test('with the agenda off a ferret is told WHEN unfinished work is written down: before the turn ends', () => {
    for (const word of [
      'Before you end a turn:',
      'what you leave undone, also a wish for later, goes on a topic first',
      'unless it has a better place; none fits: a new one.',
    ])
      expect(BEFORE).toContain(word);
  });

  test('the text for both says how an item names its topic, and that it may name none', () => {
    for (const word of ['`topic: T12`', '`newTopic: "<title>"`', 'None fits: name none.'])
      expect(TOGETHER).toContain(word);
  });

  test('a lead is told where the guide to writing a topic page is, once, where the agenda runs', () => {
    expect(TOGETHER).toContain('Before you write a topic page: `fy agenda guide`');
    expect(TOPICS).not.toContain('fy agenda guide');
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
