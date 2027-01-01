/**
 * Writes `packages/std/src/durian-parts.ts`: the names of the parts the installed Durian has. The Board and Voice must know what opens a part before a text
 * is read, and neither may load the reader, so the names stand there as a list; this script is the only way it is made, and
 * `tests/unit/app/hypermedia/new-parts.test.ts` fails while it is not the installed release's.
 *
 *   bun packages/plugins/conversation/tests/support/durian-parts/generate.ts
 *
 * Lives under tests/ because it writes a file, which a plugin's runtime halves may not (banned-globals).
 */
import { FOLDER_PART_NAMES, PART_NAMES } from 'durian-markdown';

const list = (name: string, about: string, words: readonly string[]): string =>
  `/** ${about} */\nexport const ${name}: readonly string[] = [\n${words.map(word => `  '${word}',\n`).join('')}];\n`;

/** The whole source of durian-parts.ts for the installed release. */
export const durianPartsModule = (): string => {
  const folders: readonly string[] = FOLDER_PART_NAMES;
  return [
    `/**
 * THE PARTS OF THE INSTALLED DURIAN, by the word that opens each, GENERATED: never edited here. After a new release run
 * \`bun packages/plugins/conversation/tests/support/durian-parts/generate.ts\`. What is drawn of them is told in \`drawn-parts.ts\`.
 */
`,
    list(
      'DURIAN_CORE_PARTS',
      'The parts of its core.',
      PART_NAMES.filter(name => !folders.includes(name)),
    ),
    '\n',
    list('DURIAN_FOLDER_PARTS', 'The parts it keeps in folders of their own.', folders),
  ].join('');
};

if (import.meta.main)
  await Bun.write(new URL('../../../../../std/src/durian-parts.ts', import.meta.url), durianPartsModule());
