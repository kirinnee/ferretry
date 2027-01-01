/**
 * ONE READER, EVERY PLACE: whoever draws a text draws all of Durian Markdown, and no place has a rule of its own. This reads every view of the app and lists
 * who draws a text and with which reader, so a new place with another reader, or a switch for what a place may draw, is red here. (Seen red both ways:
 * with a second reader put into one view of the board, and with a switch handed to `WorkProse`.)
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
  ...['text', 'className', 'docKey', 'fileKey', 'terms', 'heights', 'key', 'mergeCards', 'postProcessing', 'by'],
]);

/** The readers that are told whose words they draw. */
const TOLD = ['WorkProse', 'LetterWords', 'HypermediaProse', 'ChangesSince', 'ProseView', 'ProvidedProse'];
/** What a place spreads that says it: the ferret's own words of an item (`merge-cards-here.tsx`), and `by` handed on. */
const SPREAD = /\bby[=:]|\{ by \}|\.\.\.(?:cards|whose|own|rest|props)\b|strangers=/u;
/** The places that say nothing, so an interactive part waits for a press there: a file, the program's own words, and words that either may have written. */
const SILENT = [
  // What the program writes about a request, and the short views of an item.
  'packages/core/asks/app/features/asks/ask-card.tsx',
  'packages/core/asks/app/features/asks/question-card.tsx',
  // Files.
  'packages/core/ferrets/app/features/files/drawn-change.tsx',
  'packages/core/ferrets/app/features/files/files-views.tsx',
  'packages/plugins/skills/app/views/skill-file-sheet.tsx',
  // An item as a topic lists it, a sentence of the program's, and the words of a request for a right.
  'packages/plugins/agenda/app/features/agenda/item/item-parts.tsx',
  'packages/plugins/agenda/app/features/agenda/topic-decisions.tsx',
  'packages/plugins/agenda/app/features/requests/allowed-text.tsx',
  // The program's lines in a chat.
  'packages/plugins/conversation/app/transcript/agent-message-rows.tsx',
  // A setting, a loop's goal, a notice.
  'packages/plugins/packs/app/components/pack-call.tsx',
  'packages/plugins/rounds/app/views/loop-screen.tsx',
  'packages/plugins/warden/app/features/warden/warden-open-notices.tsx',
];
/** The places that hold a person's own words, and no other may. */
const PERSONS = [
  'packages/plugins/agenda/app/features/agenda/item/item-overview.tsx',
  'packages/plugins/board/app/views/detail/board-detail-sections.tsx',
  'packages/plugins/board/app/views/detail/comment-thread.tsx',
  'packages/plugins/board/app/views/detail/task-joined.tsx',
  'packages/plugins/conversation/app/chat/handoff-message.tsx',
  'packages/plugins/conversation/app/hypermedia/own-text.tsx',
];

describe('every place that draws a text', () => {
  test('is among the files read here', () => {
    expect(files.length).toBeGreaterThan(1_000);
    expect(callers('WorkProse').length).toBeGreaterThan(40);
  });

  test('hands the one reader its text, and no word about what may be drawn', () => {
    const own = files.flatMap(file =>
      tagsOf(text.get(file) ?? '', 'WorkProse').flatMap(tag =>
        // The names in front of an equals sign, and those that stand alone, outside every value and every comment.
        [
          ...tag
            .replace(/^\s*\/\/.*$/gmu, '')
            .replace(/\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}|"[^"]*"/gu, '""')
            .matchAll(/\s([a-zA-Z][\w-]*)/gu),
        ]
          .map(([, name = '']) => name)
          .filter(name => !SAID.has(name))
          .map(name => `${file}: ${name}`),
      ),
    );
    expect(own).toEqual([]);
  });

  test('says whose words they are, or stands in the list of those that do not know', () => {
    const tags = files.flatMap(file =>
      TOLD.flatMap(name =>
        tagsOf(text.get(file) ?? '', name)
          .filter(tag => tag !== `<${name}>`)
          .map(tag => ({ file, tag })),
      ),
    );
    expect(tags.length).toBeGreaterThan(70);
    expect([...new Set(tags.filter(({ tag }) => !SPREAD.test(tag)).map(({ file }) => file))].sort()).toEqual(
      SILENT.sort(),
    );
    const persons = files.filter(file => /by="person"|\? 'person'|, 'person'\)/u.test(text.get(file) ?? ''));
    expect(persons).toEqual(PERSONS);
  });

  test('leaves the shell’s own Markdown to a single reference, and to the moment before the reader is there', () => {
    expect(callers('Markdown')).toEqual([
      // The stand-in while the reader loads, and where Conversation is off.
      'packages/app/src/prose/prose-view.tsx',
      // One reference, no text.
      'packages/plugins/agenda/app/components/agenda-message.tsx',
      'packages/plugins/conversation/app/composer/chip-reference.tsx',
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
