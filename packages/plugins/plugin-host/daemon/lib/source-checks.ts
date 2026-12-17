import { countedPaths, type FileSet, MAX_FOLDER_LINES, plainRelativePath, utf8Text } from './files.ts';

/**
 * WHAT THE OWNER IS ASKED TO APPROVE MUST BE WHAT THEY CAN READ. The principle the whole plugin host stands on: the bytes the
 * owner approved are exactly the bytes that run and are served, byte for byte, across restarts; anything else is refused.
 * These checks are the review half of it: a folder whose files could run, or be bundled, as something other than what the
 * diff shows is refused with a sentence BEFORE the owner is asked, so there is never a yes for code nobody could read.
 *
 * They are checks of the plain spellings, not proofs. The barriers that hold whatever a spelling is are where things run
 * (a sealed child, never the daemon) and the bundler's own list of inputs (`bun-bundler.ts` refuses a build that read a file
 * outside the approved copy).
 */

/** Source files Bun transpiles or bundles. */
const CODE_FILE = /\.[cm]?[jt]sx?$/u;
/** Config Bun may read as code or as a redirect of where imports resolve. */
const CONFIG_FILE = /(?:^|\/)(?:tsconfig[^/]*\.json|jsconfig[^/]*\.json|bunfig\.toml)$/u;
/** The only files that may hold bytes that are not UTF-8: Bun loads them as opaque assets, never as code. */
const ASSET_FILE = /\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf)$/iu;
/**
 * `macro` written plainly, or with an escape (`'\x6dacro'`, `'macro'`, `'macr\o'`): the string `macro` can be spelled
 * with escapes inside the quotes, so the scan looks for the quotes and then the escaped or plain letters.
 */
const MACRO_ATTRIBUTE =
  /(['"`])(?:m|\\x6[dD]|\\u(?:006[dD]|\{0*6[dD]\}))(?:a|\\x61|\\u(?:0061|\{0*61\}))(?:c|\\x63|\\u(?:0063|\{0*63\}))(?:r|\\x72|\\u(?:0072|\{0*72\}))(?:o|\\x6[fF]|\\u(?:006[fF]|\{0*6[fF]\}))\1/u;
/** An escaped letter of the word anywhere in a quoted string next to `type`: the looser net, for a spelling the one above missed. */
const ESCAPED_MACRO_WORD = /type['"`]?\s*:\s*(['"`])[^'"`\n]*\\[^'"`\n]*\1/u;
/**
 * Characters that make code read differently from how it runs, or that cannot be seen at all (Trojan Source): the
 * direction controls and isolates, zero-width and joining characters, the word joiner and invisible operators, the byte-order
 * mark, the soft hyphen, variation selectors, and the tag characters.
 */
const INVISIBLE =
  // biome-ignore lint/suspicious/noMisleadingCharacterClass: the class lists combining and joining characters ON PURPOSE: they are exactly what is being refused
  /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB]|[\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/u;
/** The same set, global, built once: a diff of a million lines asks it a million times. */
const INVISIBLE_EVERYWHERE = new RegExp(INVISIBLE.source, 'gu');

const codePoint = (char: string): string =>
  `U+${(char.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, '0')}`;

/** A text with every invisible or direction-changing character written out as `\\u{XXXX}`, so the owner can see it in a diff. */
export function revealInvisible(text: string): string {
  return text.replace(
    INVISIBLE_EVERYWHERE,
    char => `\\u{${(char.codePointAt(0) as number).toString(16).toUpperCase()}}`,
  );
}

/** Whether a text holds any invisible or direction-changing character. */
export const hasInvisible = (text: string): boolean => INVISIBLE.test(text);

/** The first invisible or direction-changing character of a text, with where it is, or `undefined`. */
export function invisibleIn(text: string): { readonly point: string; readonly line: number } | undefined {
  const found = INVISIBLE.exec(text);
  if (found === null) return undefined;
  return { point: codePoint(found[0]), line: text.slice(0, found.index).split('\n').length };
}

/** Where an import specifier points: a refusal sentence, or `undefined` when it stays inside the folder (or is a package). */
export function specifierProblem(from: string, specifier: string): string | undefined {
  if (/^(?:\/|\\|file:|[A-Za-z]:[\\/]|~)/u.test(specifier))
    return `${from} imports "${specifier}", an absolute path; an import may only name a file inside the plugin's own folder`;
  if (specifier.startsWith('.')) {
    const directory = from.split('/').slice(0, -1);
    for (const part of specifier.split('/')) {
      if (part === '..') {
        if (directory.length === 0)
          return `${from} imports "${specifier}", which leaves the plugin's folder; an import may only name a file inside it`;
        directory.pop();
      } else if (part !== '.' && part !== '') directory.push(part);
    }
  }
  return undefined;
}

/** `from 'x'`, `import 'x'`, `import('x')`, `require('x')`: every plain-spelled specifier of a source file. */
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"`])([^'"`\n]+)\1/gu;

/**
 * THE FIRST REASON A FOLDER CANNOT BE REVIEWED AS WHAT IT IS, or `undefined`. Every counted file is checked: a name or a text
 * holding an invisible character, bytes that are not UTF-8 where Bun may still load them (the diff would show "binary" for
 * code that runs), a macro import, an import that leaves the folder, and config that redirects where imports resolve.
 */
export function sourceProblem(files: FileSet): string | undefined {
  const decoded = new Map<string, string>();
  for (const path of countedPaths(files)) {
    if (!plainRelativePath(path)) return `${path} is not a plain file name`;
    const hidden = invisibleIn(path);
    if (hidden !== undefined)
      return `a file name holds an invisible or direction-changing character (${hidden.point}): ${JSON.stringify(path)}`;
    const bytes = files.get(path) as Uint8Array;
    const text = utf8Text(bytes);
    if (text === undefined) {
      if (!ASSET_FILE.test(path))
        return `${path} is not UTF-8 text; only images and fonts may hold other bytes, because the owner reads every other file in full and Bun would still load it`;
      continue;
    }
    decoded.set(path, text);
  }
  let lines = 0;
  for (const text of decoded.values())
    for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) lines += 1;
  if (lines > MAX_FOLDER_LINES)
    return `the folder holds ${String(lines)} lines of text; more than ${String(MAX_FOLDER_LINES)} is more than anyone reads before saying yes`;
  for (const [path, text] of decoded) {
    if (CODE_FILE.test(path) || CONFIG_FILE.test(path) || /\.(?:json|toml|ya?ml|txt|html?|css)$/iu.test(path)) {
      const hidden = invisibleIn(text);
      if (hidden !== undefined)
        return `${path} holds an invisible or direction-changing character (${hidden.point}) on line ${String(hidden.line)}: it can make code read differently from how it runs`;
    }
    if (CODE_FILE.test(path)) {
      if (MACRO_ATTRIBUTE.test(text) || ESCAPED_MACRO_WORD.test(text))
        return `${path} asks Bun to run code while it is built (a macro import); an added plugin cannot`;
      for (const match of text.matchAll(SPECIFIER)) {
        const problem = specifierProblem(path, match[2] as string);
        if (problem !== undefined) return problem;
      }
    }
    if (CONFIG_FILE.test(path)) {
      if (path.endsWith('bunfig.toml')) return `${path} would change how Bun runs; an added plugin cannot carry one`;
      if (/"(?:paths|baseUrl|extends|rootDirs?)"\s*:/u.test(text))
        return `${path} redirects where imports resolve (paths, baseUrl or extends); an added plugin cannot`;
    }
  }
  return undefined;
}

/**
 * The first build input that is not inside the approved copy, from the bundler's own list of what it read (paths relative to
 * the copy; anything absolute or starting `..` is outside), or `undefined`. A bundle that read a file the owner did not
 * approve is never kept.
 */
export function outsideInput(inputs: readonly string[]): string | undefined {
  return inputs.find(input => !plainRelativePath(input));
}
