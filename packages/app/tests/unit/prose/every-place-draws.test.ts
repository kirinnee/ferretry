/**
 * ONE READER, EVERY PLACE: whoever draws a text draws all of Durian Markdown, and no place has a rule of its own. This reads every view of the app and lists
 * who draws a text and with which reader, so a new place with another reader, or a switch for what a place may draw, is red here.
 */
import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '../../../../..');
const HALVES = ['packages/app/src/**/*.tsx', 'packages/core/*/app/**/*.tsx', 'packages/plugins/*/app/**/*.tsx'];
const files = HALVES.flatMap(half => [...new Bun.Glob(half).scanSync(ROOT)]).sort();
const text = new Map(
  await Promise.all(files.map(async file => [file, await Bun.file(`${ROOT}/${file}`).text()] as const)),
);
/** The opening tags of one view in one file, from their name to the end of what they are given. */
const tagsOf = (source: string, name: string): readonly string[] =>
  [...source.matchAll(new RegExp(`<${name}(?![\\w.])`, 'gu'))].map(({ index }) => {
    let deep = 0;
    for (let at = index; at < source.length; at += 1) {
      const sign = source[at];
      if (sign === '{') deep += 1;
      else if (sign === '}') deep -= 1;
      else if (sign === '>' && deep === 0 && source[at - 1] !== '=') return source.slice(index, at + 1);
    }
    return source.slice(index);
  });
const callers = (name: string): readonly string[] =>
  files
    // A tag that is given nothing stands in a comment.
    .flatMap(file => tagsOf(text.get(file) ?? '', name).flatMap(tag => (tag === `<${name}>` ? [] : [file])))
    .sort();

/** What a place may say of its text: which it is, what it is called, whose words explain it. Never what of it is drawn. */
const SAID: ReadonlySet<string> = new Set([
  ...['text', 'className', 'docKey', 'fileKey', 'terms', 'heights', 'key', 'mergeCards', 'postProcessing'],
]);

describe('every place that draws a text', () => {
  test('is among the files read here', () => {
    expect(files.length).toBeGreaterThan(1_000);
    expect(callers('WorkProse').length).toBeGreaterThan(40);
  });

  test('hands the one reader its text, and no word about what may be drawn', () => {
    const own = files.flatMap(file =>
      tagsOf(text.get(file) ?? '', 'WorkProse').flatMap(tag =>
        // The names in front of an equals sign, and those that stand alone, outside every value.
        [...tag.replace(/\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}|"[^"]*"/gu, '""').matchAll(/\s([a-zA-Z][\w-]*)/gu)]
          .map(([, name = '']) => name)
          .filter(name => !SAID.has(name))
          .map(name => `${file}: ${name}`),
      ),
    );
    expect(own).toEqual([]);
  });

  test('leaves the shell’s own Markdown to a single reference, and to the moment before the reader is there', () => {
    expect(callers('Markdown')).toEqual([
      // The stand-in while the reader loads, and where Conversation is off.
      'packages/app/src/prose/prose-view.tsx',
      // One reference, no text.
      'packages/plugins/agenda/app/components/agenda-message.tsx',
      // To be drawn by the one reader next: a person's own words, and the words of a Request beside them.
      'packages/plugins/agenda/app/features/requests/allowed-text.tsx',
      'packages/plugins/conversation/app/composer/chip-reference.tsx',
      'packages/plugins/conversation/app/queue/queue-prose.tsx',
      'packages/plugins/conversation/app/queue/queue-prose.tsx',
      'packages/plugins/conversation/app/transcript/agent-message-rows.tsx',
      'packages/plugins/conversation/app/transcript/agent-message-rows.tsx',
      'packages/plugins/conversation/app/transcript/agent-message-rows.tsx',
      'packages/plugins/packs/app/components/card-parts.tsx',
      'packages/plugins/plugin-host/app/views/added-by-you.tsx',
    ]);
  });

  test('has the words of strangers go one way: the reader, told that they are strangers’', () => {
    expect(callers('ProseView')).toEqual([
      'packages/app/src/prose/work-prose.tsx',
      'packages/plugins/pulls/app/features/pr-page/safe-prose.tsx',
    ]);
    const [tag = ''] = tagsOf(
      text.get('packages/plugins/pulls/app/features/pr-page/safe-prose.tsx') ?? '',
      'ProseView',
    );
    expect(tag).toContain('strangers={strangers}');
  });
});
