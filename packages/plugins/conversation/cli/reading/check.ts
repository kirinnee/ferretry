/**
 * THE DOCCHECK AN AGENT CAN RUN ON A MESSAGE BEFORE SENDING IT, OR ON A `.dh.md` FILE (`fy render check <file|->`).
 *
 * Two readers, one list of problems:
 *
 *  - Durian's own `check` (the format's rules: an unclosed fence, a chart with no series, a part past its caps), read
 *    with the options a chat message is read with — no front matter, because a message that starts with `---` is
 *    Markdown the reader sees — so a message is checked as it will be drawn.
 *  - the fences only the app decides: an `interactive` part, read by the app's own rule, a `codewalk` with words it would not show, and the words that are never drawn
 *    (`mermaid`, `fy-render`), each with what to write in its place.
 *
 * A path that ends in `.dh.md` (Durian Markdown's own ending) is a FILE, and one with no part should be a plain `.md`. Every other path is a message.
 *
 * Nothing runs this automatically (no hook, no gate on an agent's output): it is a command an agent chooses to run.
 */
import { readConfigText } from '@ferretry/std/yaml';
import {
  type Block,
  check,
  type ParseOptions,
  type Problem,
  parse,
  setYamlParser,
  UNTRUSTED_LIMITS,
} from 'durian-markdown';
import { citedReferencesFence, REFERENCE_LIST_LIMITS } from '../../contract/cited-references.ts';
import { unshownInWalk } from '../../contract/code-walk-words.ts';
import { plainFences, writtenText } from '../../contract/durian-fences.ts';
import { heavyOf, heavyWords } from '../../contract/heavy-drawings.ts';
import { ownFences, readInteractive } from '../../contract/interactive.ts';
import { INTERACTIVE_BLOCK_NAME, INTERACTIVE_WORD } from '../../contract/interactive-name.ts';
import { MEDIA_PREFIXES } from '../../contract/media-addresses.ts';

/** One problem: the 1-based line of the message it is on, how bad it is, and what to do. */
export interface Finding {
  readonly line: number;
  readonly level: 'error' | 'warn';
  readonly message: string;
}

/**
 * The size a message may be and still be read as hypermedia. It is the app's own number (`MESSAGE_LIMITS` in
 * `app/hypermedia/limits.ts`); a CLI half cannot import an app half, so `tests/unit/cli/render-check.test.ts` pins the
 * two together.
 */
const CHECK_LIMITS = { maxInputBytes: 300_000 } as const;

/**
 * How much of a message the command reads: one byte past the cap, so a message over it is known to be over without the
 * rest of an arbitrarily large file or pipe being read into memory.
 */
export const CHECK_READ_BYTES = CHECK_LIMITS.maxInputBytes + 1;

/** What the text is: a message for the chat, or a file that stays one. */
export type Checked = 'message' | 'file';

/** A `.dh.md` path is a file; anything else, standard input too, is a message. */
export const checkedAs = (path: string): Checked => (path.toLowerCase().endsWith('.dh.md') ? 'file' : 'message');

/** The whole answer past the cap: the app shows such a message as text; a file is drawn, but this command reads no further. */
const overCap = (as: Checked): Finding => ({
  line: 1,
  level: 'error',
  message: `the ${as} is over ${CHECK_LIMITS.maxInputBytes.toLocaleString('en-US')} bytes, so it is ${as === 'file' ? 'too long to check' : 'shown as text'}`,
});

/** The longest a diagnostic's own words may run on a line of the terminal; message text is clipped to this. */
const MAX_DIAGNOSTIC_CHARACTERS = 200;

/** C0 and C1 controls, DEL, zero-width and bidi marks, line and paragraph separators and the byte order mark. */
const UNSAFE_CHARACTER = new RegExp(
  '[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069\\ufeff]',
  'gu',
);

/**
 * Text that came from the message (or from a path on the command line), made safe to print: every character that could
 * drive a terminal or hide the end of a line is shown as `\u{hex}`, and the result is clipped to
 * {@link MAX_DIAGNOSTIC_CHARACTERS} with an ellipsis. Pure.
 */
export function diagnosticText(text: string): string {
  const escaped = text.replace(UNSAFE_CHARACTER, each => `\\u{${(each.codePointAt(0) as number).toString(16)}}`);
  const characters = [...escaped];
  return characters.length <= MAX_DIAGNOSTIC_CHARACTERS
    ? escaped
    : `${characters.slice(0, MAX_DIAGNOSTIC_CHARACTERS - 1).join('')}…`;
}

/**
 * The fence words the app draws as the code they are, and what to write in their place. The guide teaches none of them; an agent that writes one
 * anyway is told here.
 * `tests/unit/cli/render-check.test.ts` pins the words to what the app draws.
 */
const CODE_FENCES: ReadonlyMap<string, string> = new Map([
  ['mermaid', 'write a `graph`, `sequence`, `state`, `class`, `er` or `gantt` fence'],
  ['fy-render', 'write a `chart`, a picture by its own line, or an `interactive` fence for a script of yours'],
]);

/** A fence line, wherever it sits: after quote marks and a list marker, a run of three or more backticks or tildes. */
const FENCE_LINE = /^(?<prefix>[ \t>]*(?:[-*+]\s+|\d+[.)]\s+)?)(?<run>`{3,}|~{3,})(?<info>.*)$/u;

let configured = false;
/** Durian reads YAML through a parser the host gives it; ours is the repository's bounded reader. Set once. */
function configureYaml(): void {
  if (configured) return;
  configured = true;
  setYamlParser(text => {
    const read = readConfigText(text);
    if (!read.ok) throw new Error(read.errors[0]?.message ?? 'the YAML could not be read');
    return read.read.value;
  });
}

/** U+FEFF: three bytes at the start of a file saved by an editor that writes one. */
const BYTE_ORDER_MARK = '\u{feff}';

const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/**
 * What one scan of a message's fences found: the problems only the app knows, the held parts, and the 1-based
 * lines each held part spans (Durian reads those as parts and may call them errors the app never raises).
 */
interface FenceScan {
  readonly found: Finding[];
  readonly held: readonly { readonly from: number; readonly to: number }[];
}

/** The fences of a message whose word only the app decides; a fence inside another fence is an example. */
function scanFences(text: string): FenceScan {
  // Durian ends a line at LF, CRLF or a bare CR; so does this scan, with the same line numbers (a CRLF is one break).
  const lines = text.replace(/\r\n?/gu, '\n').split('\n');
  const found: Finding[] = [];
  const held: { from: number; to: number }[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const open = FENCE_LINE.exec(lines[index] as string)?.groups;
    if (open === undefined) continue;
    const run = open.run as string;
    const info = (open.info as string).trim();
    // Its end: the next line that is only a run of the same mark, at least as long. Unclosed runs to the end of the text.
    let end = lines.length;
    for (let next = index + 1; next < lines.length; next += 1) {
      const close = FENCE_LINE.exec(lines[next] as string)?.groups;
      if (
        close !== undefined &&
        (close.info as string).trim() === '' &&
        (close.run as string)[0] === run[0] &&
        (close.run as string).length >= run.length
      ) {
        end = next;
        break;
      }
    }
    const first = info.split(/\s+/u)[0];
    const instead = CODE_FENCES.get(first as string);
    if (instead !== undefined) {
      // Only a CLOSED part is held: Durian's complaints about the body of a part the app never draws are not the message's
      // problems. An UNCLOSED one keeps every Durian error, the missing closing fence first: that is a broken message.
      if (end < lines.length) held.push({ from: index + 1, to: end + 1 });
      found.push({
        line: index + 1,
        level: 'warn',
        message: `a ${first} fence is not drawn by the app, so it is shown as plain code; ${instead}`,
      });
    } else if (first === INTERACTIVE_WORD && end < lines.length) {
      const read = readInteractive(lines.slice(index + 1, end).join('\n'));
      if (!read.ok)
        found.push({ line: index + 1, level: 'error', message: `${read.reason}; it is shown as plain code` });
    } else if (first === 'codewalk' && end < lines.length) {
      const unshown = unshownInWalk(info.slice(first.length), lines.slice(index + 1, end));
      if (unshown !== undefined)
        found.push({
          line: index + 1 + unshown.at,
          level: 'error',
          message: `codewalk: ${unshown.why}; it is shown as plain code`,
        });
    }
    index = end;
  }
  return { found, held };
}

/**
 * What Durian says about what the app reads itself: marks drawn as the words they are (`app/hypermedia/with-references.ts`: a formula, a
 * spark line, a `[[type:name]]`, and a citation of a text with no list; "$5 and $10" is not a problem of a chat message). And a references list is its own text for another agent, so the size
 * Durian allows a part's text (400 tokens, some fifteen sources) is not asked of it. The words of a code walk nobody would see are named by our own rule (`contract/code-walk-words.ts`), which knows more of them.
 */
const UNDRAWN_MARK =
  /^(?:math|spark): |^\[\[|^\[LLM text present\] references |^diff: this diff block has no "@@|^\[part data\] codewalk: before the first @step /u;
const CITATION = /^references: /u;

/**
 * The text Durian checks: a fence word that is a part to it and plain code to the app is renamed, as the app does, and so is the interactive part,
 * which is ours. A `diff` with no `@@` line is a code block to both, and that is what most of them are: it is no problem of a message.
 */
function asRead(text: string): { readonly text: string; readonly cited: boolean } {
  const lines = text.replace(/\r\n?/gu, '\n').split('\n');
  const cited = citedReferencesFence(lines);
  ownFences(lines);
  plainFences(lines, (open, word) => word === 'references' && open !== cited);
  return { text: lines.join('\n'), cited: cited !== undefined };
}

/** The charts and animations that are so big that the app draws them only after a press: who writes one can make it smaller. */
function waiting(blocks: readonly Block[]): readonly Finding[] {
  return blocks.flatMap(block => {
    const heavy = heavyOf(block);
    if (heavy !== undefined)
      return [
        {
          line: block.line,
          level: 'warn' as const,
          message: `${heavyWords(heavy)} A reader has to press "Draw it" to see it; make it smaller, and it is drawn by itself`,
        },
      ];
    const { body, items = [] } = block as {
      readonly body?: unknown;
      readonly items?: readonly { readonly body: readonly Block[] }[];
    };
    return [
      ...(Array.isArray(body) ? waiting(body as readonly Block[]) : []),
      ...items.flatMap(item => waiting(item.body ?? [])),
    ];
  });
}

/**
 * Durian's problems for one message, as it is read in chat: no front matter, the message size cap, and Durian's
 * `UNTRUSTED_LIMITS` (the caps the chat reads every message with, `app/hypermedia/parse-message.ts`), so a message over one of its
 * YAML or animation caps is told so here and is not drawn there. THIS COMMAND READS AN AGENT'S MESSAGE, NOT AN AUTHORED PAGE:
 * no Durian call in the product uses the default `LIMITS` (sized for authored pages), this one included.
 */
function durianFindings(text: string, as: Checked): Finding[] {
  configureYaml();
  const read = asRead(text);
  const options: ParseOptions = {
    // Durian's own rule for the ending: a `.dh.md` holds a part. A fixed name, never the path that was typed.
    ...(as === 'file' ? { path: 'page.dh.md' } : {}),
    frontMatter: false,
    mediaPrefixes: MEDIA_PREFIXES,
    limits: { ...UNTRUSTED_LIMITS, ...CHECK_LIMITS, ...(read.cited ? REFERENCE_LIST_LIMITS : {}) },
    blocks: [{ name: INTERACTIVE_BLOCK_NAME }],
  };
  const wrong = check(read.text, options)
    .filter(({ message }) => !UNDRAWN_MARK.test(message) && (read.cited || !CITATION.test(message)))
    .map((problem: Problem) => ({ line: problem.line, level: problem.level, message: writtenText(problem.message) }));
  return [...wrong, ...waiting(parse(read.text, options).blocks)];
}

/**
 * Every problem of a message, in the order it appears. Pure over its input. A message past the size cap is answered by
 * the size finding alone, before Durian or the scan reads a byte of it: it is shown as text, so nothing
 * inside it is a part to check.
 *
 * THE CAP COUNTS THE BYTES AS READ, A BYTE ORDER MARK INCLUDED (a bounded read keeps it: `plugin-host.ts`), and then ONE
 * leading mark is dropped, as the reader of a message drops it, before Durian and the fence scan see the text: with the
 * mark in front, the first line is no fence to the scan and a broken part there would pass as "no problems found".
 * A diagnostic's line number is the same either way (the mark is not a line).
 */
export function checkMessage(read: string, as: Checked = 'message'): readonly Finding[] {
  if (byteLength(read) > CHECK_LIMITS.maxInputBytes) return [overCap(as)];
  const text = read.startsWith(BYTE_ORDER_MARK) ? read.slice(BYTE_ORDER_MARK.length) : read;
  const { found, held } = scanFences(text);
  // A CLOSED held part is shown as code and the scan above already says so as a warning: Durian's own errors on its body
  // are about a part the app never draws, so they are not the message's problems.
  const durian = durianFindings(text, as).filter(
    finding => finding.level !== 'error' || !held.some(span => finding.line >= span.from && finding.line <= span.to),
  );
  return [...durian, ...found]
    .map((finding, order) => ({ finding, order }))
    .sort((a, b) => a.finding.line - b.finding.line || a.order - b.order)
    .map(({ finding }) => finding);
}

/**
 * `line 8: a code fence is never closed` — a warning says so before its words. The words are escaped and bounded
 * ({@link diagnosticText}): some carry text from the message itself, and a terminal must never obey it.
 */
export const findingLine = (finding: Finding): string =>
  `line ${finding.line}: ${finding.level === 'warn' ? 'warning: ' : ''}${diagnosticText(finding.message)}`;
