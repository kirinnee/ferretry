import { FACE_LIMITS } from './limits.ts';

/**
 * WHAT A FACE FILE LOOKS LIKE. One text file a ferret writes:
 *
 *   <!-- fy face 1 -->
 *   <title>Garden</title>
 *   <style>button { font: inherit }</style>
 *   <script type="fy/face">
 *   face(({ ferrets }) => ferrets.map(f => `<button data-open="${f.id}">${f.name}</button>`).join(''))
 *   </script>
 *
 * `type="fy/face"` so an app that does not know faces runs nothing. `fy render check`, the preview and the frame all read it
 * through {@link readFaceFile}, so they cannot disagree about what a face file is. Reading is TEXT ONLY: nothing is run.
 */

/** The first line, exactly. The number is the version of this file format. */
export const FACE_FIRST_LINE = '<!-- fy face 1 -->';
export const FACE_SCRIPT_TYPE = 'fy/face';
export const FACE_SCRIPT_OPEN = `<script type="${FACE_SCRIPT_TYPE}">`;

export interface FaceFile {
  readonly title: string;
  /** Every `<style>` block, joined by a line break; empty when there is none. */
  readonly css: string;
  readonly code: string;
  /** The line (1-based) the CSS and the code start on in the file, so a later sentence can say "line 14". */
  readonly cssLine: number;
  readonly codeLine: number;
}

/** A sentence a person reads: where, what is wrong, what to write instead. */
export interface FaceFileProblem {
  readonly line: number;
  readonly sentence: string;
}

export type FaceFileResult = ({ readonly ok: true } & FaceFile) | ({ readonly ok: false } & FaceFileProblem);

const refuse = (line: number, sentence: string): FaceFileResult => ({ ok: false, line, sentence });

const lineAt = (text: string, offset: number): number => {
  let line = 1;
  for (let index = text.indexOf('\n'); index !== -1 && index < offset; index = text.indexOf('\n', index + 1)) line += 1;
  return line;
};

const SCRIPT_OPEN = /^<script(\s[^>]*)?>/iu;
const FACE_SCRIPT = /^<script\s+type\s*=\s*(["'])fy\/face\1\s*>/iu;
const TITLE_OPEN = /^<title\s*>/iu;
const STYLE_OPEN = /^<style\s*>/iu;
const VERSION_LINE = /^<!--\s*fy face\s+(\d+)\s*-->\s*$/iu;

/** More blocks and comments than any face needs: each one is searched for from its own start. */
const BLOCKS = 200;

/** Line breaks, control characters, and the signs that turn the direction of writing round. */
const NOT_WORDS = /[\s\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu;

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

/**
 * The parts of a face file, or the first thing wrong with it as a {@link FaceFileProblem}. Reads: the first line, one
 * `<title>`, any number of `<style>` blocks, exactly one `<script type="fy/face">`, and nothing else but white space and
 * comments. A face draws by RETURNING html from `face(...)`, so markup outside the script is refused with that said.
 */
export function readFaceFile(text: string): FaceFileResult {
  if (utf8Bytes(text) > FACE_LIMITS.fileBytes) {
    return refuse(1, `line 1: the file is over ${FACE_LIMITS.fileBytes / 1024} KB. Make the face smaller.`);
  }
  const source = text.charCodeAt(0) === 0xfe_ff ? text.slice(1) : text;
  const firstEnd = source.indexOf('\n');
  const first = (firstEnd === -1 ? source : source.slice(0, firstEnd)).replace(/\r$/u, '');
  const version = VERSION_LINE.exec(first);
  if (version === null) {
    return refuse(1, `line 1: a face file starts with this line, by itself: ${FACE_FIRST_LINE}`);
  }
  if (version[1] !== '1') {
    return refuse(1, `line 1: this app reads face version 1 only. Start the file with: ${FACE_FIRST_LINE}`);
  }

  let title: string | undefined;
  const styles: string[] = [];
  let cssLine = 0;
  let code: string | undefined;
  let codeLine = 0;
  let at = firstEnd === -1 ? source.length : firstEnd + 1;

  let blocks = 0;
  while (at < source.length) {
    const rest = source.slice(at);
    const skipped = rest.length - rest.trimStart().length;
    if (skipped > 0) {
      at += skipped;
      continue;
    }
    const here = lineAt(source, at);
    blocks += 1;
    if (blocks > BLOCKS)
      return refuse(here, `line ${here}: more than ${BLOCKS} blocks and comments. Put the CSS in one <style>.`);
    if (rest.startsWith('<!--')) {
      const end = rest.indexOf('-->');
      if (end === -1) return refuse(here, `line ${here}: this comment never ends. Close it with -->`);
      at += end + 3;
      continue;
    }
    if (TITLE_OPEN.test(rest)) {
      const open = (TITLE_OPEN.exec(rest) as RegExpExecArray)[0].length;
      const end = rest.toLowerCase().indexOf('</title>', open);
      if (end === -1) return refuse(here, `line ${here}: <title> never ends. Close it with </title>`);
      if (title !== undefined) return refuse(here, `line ${here}: a second <title>. A face has one.`);
      const words = rest.slice(open, end).replace(NOT_WORDS, ' ').trim();
      if (/^normal look$/iu.test(words))
        return refuse(here, `line ${here}: "Normal look" is the app's own word. Give the face another title.`);
      if (words === '' || /[<>]/u.test(words) || words.length > FACE_LIMITS.titleCharacters) {
        return refuse(
          here,
          `line ${here}: the title is plain words, 1 to ${FACE_LIMITS.titleCharacters} characters, like: <title>Garden</title>`,
        );
      }
      title = words;
      at += end + '</title>'.length;
      continue;
    }
    if (STYLE_OPEN.test(rest)) {
      const open = (STYLE_OPEN.exec(rest) as RegExpExecArray)[0].length;
      const end = rest.toLowerCase().indexOf('</style>', open);
      if (end === -1) return refuse(here, `line ${here}: <style> never ends. Close it with </style>`);
      if (styles.length === 0) cssLine = lineAt(source, at + open);
      styles.push(rest.slice(open, end));
      at += end + '</style>'.length;
      continue;
    }
    if (SCRIPT_OPEN.test(rest)) {
      const face = FACE_SCRIPT.exec(rest);
      if (face === null) {
        return refuse(here, `line ${here}: the only script a face has opens with: ${FACE_SCRIPT_OPEN}`);
      }
      if (code !== undefined) {
        return refuse(here, `line ${here}: a second script. A face has one: put all its code in the first.`);
      }
      const end = rest.toLowerCase().indexOf('</script>', face[0].length);
      if (end === -1) return refuse(here, `line ${here}: the script never ends. Close it with </script>`);
      code = rest.slice(face[0].length, end);
      codeLine = lineAt(source, at + face[0].length);
      at += end + '</script>'.length;
      continue;
    }
    return refuse(
      here,
      `line ${here}: nothing is drawn outside the script. Return the HTML from face(...) instead of writing it here.`,
    );
  }

  if (title === undefined) return refuse(2, 'line 2: a face has a title. Add: <title>Garden</title>');
  if (code === undefined) return refuse(2, `line 2: a face has a script. Add: ${FACE_SCRIPT_OPEN} ... </script>`);
  return { ok: true, title, css: styles.join('\n'), code, cssLine, codeLine };
}
