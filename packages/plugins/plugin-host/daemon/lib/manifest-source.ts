/**
 * `manifest.ts` MUST BE DATA (docs/code-plugins.md, "The manifest"). The daemon reads the manifest of a version nobody has
 * approved yet, to show the owner what it declares; if reading it could run the author's code, a ferret that wrote the file
 * would run code on the machine before the owner said yes. So before the text goes anywhere, this proves it holds nothing
 * but: the SDK import, `export default definePlugin( … )`, and inside it only literals (strings, numbers, true, false,
 * null, objects, arrays) and the SDK's own builders. No variable, no member access, no operator, no function, no template
 * substitution, no spread: nothing a program could compute with. The check is a tokenizer, not a parser: any character or
 * word it does not know is a refusal, so what it cannot read it does not run.
 */

/** The builders a manifest may call, and the only specifiers it may import them from. */
export const SDK_BUILDERS: ReadonlySet<string> = new Set([
  'definePlugin',
  'route',
  'verb',
  'panel',
  'settingsTab',
  'screen',
  'tool',
  'renderer',
  'appAction',
  'cap',
  'audit',
]);
const SDK_SPECIFIERS: ReadonlySet<string> = new Set(['@ferretry/kernel/manifest', '@ferretry/core-gate/contract']);

const LITERAL_WORDS: ReadonlySet<string> = new Set(['true', 'false', 'null']);
const IMPORT_LINE = /^[ \t]*import[ \t]*\{([^}]*)\}[ \t]*from[ \t]*(['"])([^'"\n]+)\2[ \t]*;?[ \t]*$/u;
const NUMBER = /^-?\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?/u;
const IDENTIFIER = /^[A-Za-z_$][\w$]*/u;
const PUNCTUATION = '{}[](),:;';

/** Removes comments and checks no string is left open; strings stay (their text is data). `undefined` when something is open. */
type Piece = { readonly kind: 'word' | 'string' | 'number' | 'punct'; readonly text: string };

function tokens(source: string): readonly Piece[] | string {
  const out: Piece[] = [];
  let at = 0;
  while (at < source.length) {
    const char = source[at] as string;
    const rest = source.slice(at);
    if (/\s/u.test(char)) at += 1;
    else if (rest.startsWith('//')) at = source.indexOf('\n', at) === -1 ? source.length : source.indexOf('\n', at);
    else if (rest.startsWith('/*')) {
      const end = source.indexOf('*/', at + 2);
      if (end === -1) return 'a comment is never closed';
      at = end + 2;
    } else if (char === "'" || char === '"' || char === '`') {
      let end = at + 1;
      while (end < source.length && source[end] !== char) {
        if (source[end] === '\\') end += 1;
        else if (char !== '`' && source[end] === '\n') return 'a string runs past the end of its line';
        else if (char === '`' && source[end] === '$' && source[end + 1] === '{')
          return 'a template string substitutes a value (${…}); write the text out';
        end += 1;
      }
      if (end >= source.length) return 'a string is never closed';
      out.push({ kind: 'string', text: source.slice(at, end + 1) });
      at = end + 1;
    } else if (PUNCTUATION.includes(char)) {
      out.push({ kind: 'punct', text: char });
      at += 1;
    } else {
      const number = NUMBER.exec(rest);
      const word = IDENTIFIER.exec(rest);
      if (number !== null) {
        out.push({ kind: 'number', text: number[0] });
        at += number[0].length;
      } else if (word !== null) {
        out.push({ kind: 'word', text: word[0] });
        at += word[0].length;
      } else return `"${char}" is not allowed: a manifest holds only literals and the SDK's builders`;
    }
  }
  return out;
}

/** Whether the tokens of the default export are literals and builders only. */
function bodyProblem(pieces: readonly Piece[]): string | undefined {
  for (let index = 0; index < pieces.length; index += 1) {
    const piece = pieces[index] as Piece;
    if (piece.text === ';') return 'a manifest is one expression: a semicolon may only end it';
    if (piece.kind !== 'word') continue;
    const next = pieces[index + 1];
    if (next?.text === ':' && next.kind === 'punct') continue; // an object key
    if (LITERAL_WORDS.has(piece.text)) continue;
    if (SDK_BUILDERS.has(piece.text) && next?.text === '(' && next.kind === 'punct') continue;
    return `"${piece.text}" is not allowed: a manifest holds only literals and the SDK's builders (${[...SDK_BUILDERS].join(', ')})`;
  }
  return undefined;
}

export interface PreparedManifest {
  /** The source to evaluate: the SDK names are bound by the evaluator, and the default export is the expression. */
  readonly expression: string;
}

/** The expression `definePlugin(…)` of a manifest that is data, or the sentence that says why it is not. */
export function prepareManifest(source: string): PreparedManifest | { readonly problem: string } {
  // The import lines first, whole lines: the SDK and nothing else, and only the builders from it.
  const body: string[] = [];
  for (const line of source.split('\n')) {
    const imported = IMPORT_LINE.exec(line);
    if (imported === null) {
      body.push(line);
      continue;
    }
    if (!SDK_SPECIFIERS.has(imported[3] as string))
      return {
        problem: `manifest.ts may import only the SDK (${[...SDK_SPECIFIERS].join(', ')}), not "${imported[3]}"`,
      };
    const names = (imported[1] as string)
      .split(',')
      .map(name => name.trim())
      .filter(name => name !== '');
    const unknown = names.find(name => !SDK_BUILDERS.has(name));
    if (unknown !== undefined) return { problem: `"${unknown}" is not a builder the SDK offers` };
    body.push('');
  }
  const text = body.join('\n');
  const exported = /(^|\n)[ \t]*export[ \t]+default[ \t]+/u.exec(text);
  if (exported === null) return { problem: 'manifest.ts must export the plugin: export default definePlugin({ … })' };
  const before = text.slice(0, exported.index);
  const after = text.slice(exported.index + exported[0].length);
  const leading = tokens(before);
  if (typeof leading === 'string') return { problem: leading };
  if (leading.length > 0) return { problem: 'manifest.ts may hold only the SDK import and the default export' };
  const pieces = tokens(after);
  if (typeof pieces === 'string') return { problem: pieces };
  // `definePlugin( … )` and nothing after it but an optional semicolon.
  const last = pieces[pieces.length - 1];
  const trimmed = last?.text === ';' ? pieces.slice(0, -1) : pieces;
  if (trimmed[0]?.text !== 'definePlugin' || trimmed[1]?.text !== '(' || trimmed[trimmed.length - 1]?.text !== ')')
    return { problem: 'the default export must be a single definePlugin( … ) call' };
  const problem = bodyProblem(trimmed);
  if (problem !== undefined) return { problem };
  return { expression: after.replace(/;\s*$/u, '') };
}
