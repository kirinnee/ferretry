/**
 * Writes `cli/reading/guide-face-text.ts`: what `fy render guide face`, `face-types` and `face-examples` print. A compiled binary
 * has no repository beside it, so the text ships as constants; this script is the only way they are made and
 * `tests/unit/cli/guide-face-drift.test.ts` fails a commit where a constant and its source disagree. The three sources:
 *
 *   face            docs/fy-face.md                                         (the doc owns the words)
 *   face-types      the types of what a face is given (contract/face/types.ts) and its language (contract/face/face.d.ts)
 *   face-examples   the starters in app/src/face/kit/starters/*.html
 *
 *   bun packages/plugins/conversation/tests/support/guide-text/generate-face.ts
 *
 * Lives under tests/ because it reads and writes files, which a plugin's runtime halves may not (banned-globals).
 */

/** The declaration of `name` in a TypeScript source: from its `export` line to the line that closes it. */
function declarationOf(source: string, name: string): string | undefined {
  const lines = source.split('\n');
  const start = lines.findIndex(line => new RegExp(`^export (?:type|interface) ${name}\\b`, 'u').test(line));
  if (start === -1) return undefined;
  const first = lines[start] as string;
  // A one-line declaration ends in `;`; a block ends at the first line that is only its closing brace (or `};`).
  const end = first.trimEnd().endsWith(';') ? start : lines.findIndex((line, at) => at > start && /^\};?$/u.test(line));
  if (end === -1) return undefined;
  return lines
    .slice(start, end + 1)
    .join('\n')
    .replace(/^export /u, '');
}

/** The names of types.ts a ferret needs to read, in the order it reads them. */
const FACE_TYPE_NAMES = ['FaceState', 'FaceFerret', 'FaceWorld', 'FaceKey', 'FacePlace'] as const;

/** `face.d.ts` as a ferret reads it: no import, no `export`, so the words stand as plain declarations. */
function languageOf(dts: string): string {
  const afterImport = dts.slice(dts.indexOf('\nimport ') + 1);
  return afterImport
    .split('\n')
    .slice(1)
    .join('\n')
    .replace(/^export declare /gmu, 'declare ')
    .trim();
}

/** The text `fy render guide face-types` prints. */
/** `export const NAME = [...] as const;` as a union of its words: `'up' | 'down'`. A ferret reads the words, not the list. */
function unionOf(source: string, name: string): string {
  const list = new RegExp(`export const ${name} = \\[([^\\]]*)\\] as const;`, 'u').exec(source)?.[1];
  if (list === undefined) throw new Error(`contract/face/types.ts has no ${name}`);
  return list.split(',').map(word => word.trim()).filter(word => word !== '').join(' | ');
}

/** The `harness` of a ferret is a word, never a closed list: say so where a ferret reads it. */
const HARNESS_LINE = '  readonly harness: string; // a short lowercase word such as "claude" or "codex"; more may come';

export function faceTypesText(types: string, dts: string): string {
  const declarations = FACE_TYPE_NAMES.map(name => {
    const found = declarationOf(types, name);
    if (found === undefined) throw new Error(`contract/face/types.ts has no ${name}`);
    if (name === 'FaceKey') return `type FaceKey = ${unionOf(types, 'FACE_KEYS')};`;
    if (name === 'FacePlace') return `type FacePlace = ${unionOf(types, 'FACE_PLACES')};`;
    return found.replace(/^  readonly harness: FaceHarness;$/mu, HARNESS_LINE);
  });
  return `${declarations.join('\n\n')}\n\n${languageOf(dts)}\n`;
}

/** The text `fy render guide face-examples` prints: each starter under its name, in the order of `starters.txt` (the one list). */
export function faceExamplesText(starters: ReadonlyMap<string, string>): string {
  return `${[...starters.keys()]
    .map(name => {
      const text = starters.get(name);
      if (text === undefined) throw new Error(`no starter ${name}.html`);
      return `## ${name}.html\n\n${text.trimEnd()}`;
    })
    .join('\n\n')}\n`;
}

/** A template-literal body: the backslash, the backtick and `${` escaped, everything else as written. */
const escapeTemplate = (text: string): string =>
  text.replace(/\\/gu, '\\\\').replace(/`/gu, '\\`').replace(/\$\{/gu, '\\${');

const HEADER = `/**
 * What \`fy render guide face\`, \`face-types\` and \`face-examples\` print, GENERATED — never edited here. The doc, the types and
 * the starters own the text; these constants only ship it in the compiled binary, because a release has no repository beside
 * it. Edit the source, then run
 * \`bun packages/plugins/conversation/tests/support/guide-text/generate-face.ts\`; \`tests/unit/cli/guide-face-drift.test.ts\`
 * fails the commit that lets them disagree.
 *
 * Carries no fence of the \`fy-render\` kind: this file is source, where scripts/validate/no-fy-render-in-docs.sh refuses one.
 */
`;

interface FaceGuideSources {
  readonly guide: string;
  readonly types: string;
  readonly dts: string;
  readonly starters: ReadonlyMap<string, string>;
}

/** The whole source of guide-face-text.ts. */
export const faceGuideModule = (sources: FaceGuideSources): string =>
  `${HEADER}export const FACE_GUIDE_TEXT = \`${escapeTemplate(sources.guide)}\`;\n\nexport const FACE_TYPES_TEXT = \`${escapeTemplate(
    faceTypesText(sources.types, sources.dts),
  )}\`;\n\nexport const FACE_EXAMPLES_TEXT = \`${escapeTemplate(faceExamplesText(sources.starters))}\`;\n`;

if (import.meta.main) {
  const root = new URL('../../../../../../', import.meta.url);
  const read = async (path: string): Promise<string> => await Bun.file(new URL(path, root)).text();
  const startersDir = 'packages/app/src/face/kit/starters/';
  const starters = new Map<string, string>();
  // The ONE list of starters (starters.txt): leaving one out of the kit and the guide starts with its name leaving that line.
  for (const name of (await read(`${startersDir}starters.txt`)).split(/\s+/u).filter(word => word !== ''))
    starters.set(name, await read(`${startersDir}${name}.html`));
  const module = faceGuideModule({
    guide: await read('docs/fy-face.md'),
    types: await read('packages/plugins/conversation/contract/face/types.ts'),
    dts: await read('packages/plugins/conversation/contract/face/face.d.ts'),
    starters,
  });
  await Bun.write(new URL('packages/plugins/conversation/cli/reading/guide-face-text.ts', root), module);
}
