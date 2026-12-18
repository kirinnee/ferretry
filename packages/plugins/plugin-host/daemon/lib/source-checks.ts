import { CODE_INPUT, countedPaths, type FileSet, MAX_FOLDER_LINES, plainRelativePath, utf8Text } from './files.ts';

/**
 * THE ONE RULE: the BUILT FILES are what the owner approves. At the owner’s yes a sealed child builds each half of the approved
 * copy into one file; the build’s own list of inputs must name only files inside the copy (`lib/build-check.ts`); and those built
 * files are what is hashed, recorded as approved, run and served, byte for byte, across restarts. What the built code does at
 * run time is checked best-effort only — not a jail (PLUGIN_TRUST_SENTENCE, docs/code-plugins.md).
 *
 * So nothing in THIS file is a security gate. It does two cheap, linear things for the person reading the review:
 *
 *  - `sourceProblem`: what makes a folder UNREADABLE as what it is (a name or text with an invisible character, a line break
 *    JavaScript reads but a diff does not show, bytes that are not UTF-8 where Bun would still load them, a line too long to
 *    read, a folder with more lines than anyone reads, a settings file the build would otherwise have read). These
 *    are facts about reading, answered exactly (no pattern that guesses at what code means), and a folder that fails them is
 *    never shown as a diff and never approved.
 *  - `sourceAdvice`: what is WORTH A LOOK, shown on the review screen: a macro import, an import that leaves the folder, config
 *    that moves where imports resolve. They are patterns, a spelling can get past each of them, and nothing depends on that:
 *    the build refuses the real thing whatever it was spelled like.
 *
 * Every pass here is linear in the text and every line is capped (`MAX_LINE_CHARS`), so a hostile folder cannot make the
 * daemon’s main loop wait: the cost is bounded by the folder limits (`FOLDER_LIMITS`), and the work yields between files.
 */

/** Config Bun may read as a redirect of where imports resolve (case-insensitive: a case-insensitive disk finds `TSCONFIG.JSON`). */
const CONFIG_FILE = /(?:^|\/)(?:tsconfig[^/]*\.json|jsconfig[^/]*\.json|bunfig\.toml)$/iu;
/** The TypeScript settings files: the build ignores them (it names its own), and one that points at another file is refused. */
const TS_SETTINGS_FILE = /(?:^|\/)(?:ts|js)config[^/]*\.json$/iu;
/**
 * The line ends JavaScript knows besides `\n`: U+2028, U+2029, U+0085 (not a JS terminator, but an editor and many tools break a
 * line on it) and a carriage return not followed by `\n`. A diff splits on `\n` only, so code after one of them is run and
 * not shown (Trojan Source). CRLF is fine: the `\n` is there.
 */
const HIDDEN_LINE_BREAK = /[\u2028\u2029\u0085]|\r(?!\n)/u;
/** The files whose text is read as text by a person or by Bun, and so is checked for characters that hide. */
const READ_AS_TEXT = /\.(?:[cm]?[jt]sx?|json|toml|ya?ml|txt|html?|css)$/iu;
/** The only files that may hold bytes that are not UTF-8: Bun loads them as opaque assets, never as code. */
const ASSET_FILE = /\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf)$/iu;
/**
 * `macro` written plainly, or with an escape (`'\x6dacro'`, `'macro'`, `'macr\o'`): the string `macro` can be spelled
 * with escapes inside the quotes, so the scan looks for the quotes and then the escaped or plain letters.
 */
const MACRO_ATTRIBUTE =
  /(['"`])(?:m|\\x6[dD]|\\u(?:006[dD]|\{0*6[dD]\}))(?:a|\\x61|\\u(?:0061|\{0*61\}))(?:c|\\x63|\\u(?:0063|\{0*63\}))(?:r|\\x72|\\u(?:0072|\{0*72\}))(?:o|\\x6[fF]|\\u(?:006[fF]|\{0*6[fF]\}))\1/u;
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

/**
 * `from 'x'`, `import 'x'`, `import('x')`, `require('x')`: every plain-spelled specifier of a source file. Each alternative
 * is a keyword and then ONE run of white space, so no match can backtrack over the same run twice: linear.
 */
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)(['"`])([^'"`\n]+)\1/gu;
/** An import attribute that asks for a file to be loaded AS CODE whatever its name says (`with { type: 'ts' }`). */
const CODE_ATTRIBUTE = /\bwith\s*\{\s*type\s*:\s*(['"`])(?:[cm]?[jt]sx?)\1/u;

/** The longest line of a code or config file: past it the file is not something a person reads, and no pattern is run on it. */
export const MAX_LINE_CHARS = 2000;
/**
 * How much text a pass may read before it gives the event loop back (`Pause`). Measured: the slowest pass reads about 15 ms of
 * text per MiB, so a slice of 256 KiB holds the loop for about 4 ms, whatever the folder (8 MiB at most) holds.
 */
const SLICE_BYTES = 256 * 1024;

/** Lets the daemon’s other work run: the kernel clock’s next turn in the product, nothing in a test. */
export type Pause = () => Promise<void>;

/** A counter that calls `pause` once every `SLICE_BYTES` of text, so a long pass never holds the main loop. */
function pacer(pause: Pause): (bytes: number) => Promise<void> {
  let since = 0;
  return async bytes => {
    since += bytes;
    if (since < SLICE_BYTES) return;
    since = 0;
    await pause();
  };
}

/** The most pieces of advice a review shows. */
const MAX_ADVICE = 20;

/**
 * Whether a text holds `type: '<something with an escape in it>'`: `macro` can be spelled with an escape inside the quotes,
 * and `with { type: 'mac\x72o' }` loads a macro. A hand-made scan, one pass: a pattern for this (a quantifier inside a quantifier)
 * backtracks quadratically, and a hostile line has no reason to be short.
 */
export function escapedTypeValue(text: string): boolean {
  for (let at = text.indexOf('type'); at !== -1; at = text.indexOf('type', at + 4)) {
    let i = at + 4;
    if (text[i] === '"' || text[i] === "'" || text[i] === '`') i += 1;
    while (text[i] === ' ' || text[i] === '\t') i += 1;
    if (text[i] !== ':') continue;
    i += 1;
    while (text[i] === ' ' || text[i] === '\t') i += 1;
    const quote = text[i];
    if (quote !== '"' && quote !== "'" && quote !== '`') continue;
    for (i += 1; i < text.length && text[i] !== quote && text[i] !== '\n'; i += 1) if (text[i] === '\\') return true;
  }
  return false;
}

/** The first line of a text longer than `MAX_LINE_CHARS`, or `undefined`. One pass over the newlines. */
function longLine(text: string): number | undefined {
  let line = 1;
  let from = 0;
  for (let at = text.indexOf('\n'); ; at = text.indexOf('\n', from)) {
    const stop = at === -1 ? text.length : at;
    if (stop - from > MAX_LINE_CHARS) return line;
    if (at === -1) return undefined;
    from = at + 1;
    line += 1;
  }
}

/**
 * THE FIRST REASON A FOLDER CANNOT BE REVIEWED AS WHAT IT IS, or `undefined`. These are facts about reading, answered exactly:
 * a name or a text holding an invisible character, bytes that are not UTF-8 where Bun may still load them (the diff would show
 * "binary" for code that runs), a code or config line too long to read, and more lines than anyone reads. A folder that fails is
 * never shown as a diff and never approved. This is not what keeps a plugin inside its folder: the build is.
 */
export async function sourceProblem(files: FileSet, pause: Pause): Promise<string | undefined> {
  const tick = pacer(pause);
  const decoded = new Map<string, string>();
  for (const path of countedPaths(files)) {
    await tick((files.get(path) as Uint8Array).length);
    if (!plainRelativePath(path)) return `${path} is not a plain file name`;
    // Bun reads `bunfig.toml` from the folder it starts in, and both the build and the process start INSIDE the copy: a
    // file by that name could add a preload or a plugin to either. The name is the whole check, nothing guesses, and a
    // case-insensitive disk (macOS) finds `BUNFIG.toml` as well, so the case does not matter.
    if (path.toLowerCase() === 'bunfig.toml')
      return `${path} would change how Bun builds and runs this plugin; an added plugin cannot carry one`;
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
    await tick(text.length);
    if (!READ_AS_TEXT.test(path) && !CONFIG_FILE.test(path)) continue;
    const hidden = invisibleIn(text);
    if (hidden !== undefined)
      return `${path} holds an invisible or direction-changing character (${hidden.point}) on line ${String(hidden.line)}: it can make code read differently from how it runs`;
    const broken = HIDDEN_LINE_BREAK.exec(text);
    if (broken !== null)
      return `${path} holds a line break the diff does not show (${codePoint(broken[0])}) on line ${String(text.slice(0, broken.index).split('\n').length)}: JavaScript ends a line there, so code after it runs without being shown; use plain line ends`;
    if (TS_SETTINGS_FILE.test(path) && /extends|\\/u.test(text))
      return `${path} points at another settings file (extends); the build uses its own settings and reads none from a plugin, so a file that points elsewhere is not accepted`;
    if (CODE_INPUT.test(path) || CONFIG_FILE.test(path)) {
      const long = longLine(text);
      if (long !== undefined)
        return `${path} has a line (${String(long)}) longer than ${String(MAX_LINE_CHARS)} characters; nobody reads that, and a minified file is not a source the owner can approve`;
    }
  }
  return undefined;
}

/**
 * WHAT IS WORTH A LOOK, for the review screen: patterns, never a gate (see the top of this file). Run only on a folder that
 * passed `sourceProblem`, so every line is short and every pass below is linear.
 */
export async function sourceAdvice(files: FileSet, pause: Pause): Promise<readonly string[]> {
  const tick = pacer(pause);
  const advice: string[] = [];
  const note = (sentence: string): void => {
    if (advice.length < MAX_ADVICE) advice.push(sentence);
  };
  for (const path of countedPaths(files)) {
    const text = utf8Text(files.get(path) as Uint8Array);
    if (text === undefined) continue;
    await tick(text.length);
    if (CODE_INPUT.test(path)) {
      if (MACRO_ATTRIBUTE.test(text) || escapedTypeValue(text) || CODE_ATTRIBUTE.test(text))
        note(
          `${path} looks like it asks Bun to run code while it is built (a macro import) or to load a file as code whatever its name says; the build refuses both`,
        );
      for (const match of text.matchAll(SPECIFIER)) {
        const problem = specifierProblem(path, match[2] as string);
        if (problem !== undefined) note(problem);
      }
    }
    if (CONFIG_FILE.test(path)) {
      if (/paths|baseUrl|extends|rootDirs?|\\/u.test(text))
        note(
          `${path} may redirect where imports resolve (paths, baseUrl or extends); the build ignores it and uses its own settings`,
        );
    }
    if (/(?:^|\/)\.env(?:\.|$)/u.test(path))
      note(`${path} is an environment file; the plugin\u2019s process is started without reading it`);
  }
  return advice;
}
