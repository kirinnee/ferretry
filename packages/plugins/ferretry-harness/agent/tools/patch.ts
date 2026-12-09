// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/patch/index.ts —
// MIT, Copyright (c) 2025 opencode. Changes: Effect, the Rust-compat entry points (`maybeParseApplyPatch*`), the
// filesystem walker and the unified-diff text removed; only the grammar parser and the chunk applier remain.
import { splitBom } from './text';

export type Hunk =
  | { readonly type: 'add'; readonly path: string; readonly contents: string }
  | { readonly type: 'delete'; readonly path: string }
  | {
      readonly type: 'update';
      readonly path: string;
      readonly move_path?: string;
      readonly chunks: readonly UpdateFileChunk[];
    };

export interface UpdateFileChunk {
  readonly old_lines: readonly string[];
  readonly new_lines: readonly string[];
  readonly change_context?: string;
  readonly is_end_of_file?: boolean;
}

const at = (lines: readonly string[], index: number): string => lines[index] ?? '';

function parsePatchHeader(
  lines: readonly string[],
  startIdx: number,
): { filePath: string; movePath?: string; nextIdx: number } | null {
  const current = at(lines, startIdx);

  if (current.startsWith('*** Add File:')) {
    const filePath = current.slice('*** Add File:'.length).trim();
    return filePath ? { filePath, nextIdx: startIdx + 1 } : null;
  }
  if (current.startsWith('*** Delete File:')) {
    const filePath = current.slice('*** Delete File:'.length).trim();
    return filePath ? { filePath, nextIdx: startIdx + 1 } : null;
  }
  if (current.startsWith('*** Update File:')) {
    const filePath = current.slice('*** Update File:'.length).trim();
    let movePath: string | undefined;
    let nextIdx = startIdx + 1;
    if (nextIdx < lines.length && at(lines, nextIdx).startsWith('*** Move to:')) {
      movePath = at(lines, nextIdx).slice('*** Move to:'.length).trim();
      nextIdx++;
    }
    return filePath ? { filePath, movePath, nextIdx } : null;
  }
  return null;
}

function parseUpdateFileChunks(
  lines: readonly string[],
  startIdx: number,
): { chunks: UpdateFileChunk[]; nextIdx: number } {
  const chunks: UpdateFileChunk[] = [];
  let i = startIdx;

  while (i < lines.length && !at(lines, i).startsWith('***')) {
    if (at(lines, i).startsWith('@@')) {
      const contextLine = at(lines, i).substring(2).trim();
      i++;
      const oldLines: string[] = [];
      const newLines: string[] = [];
      let isEndOfFile = false;

      while (i < lines.length && !at(lines, i).startsWith('@@') && !at(lines, i).startsWith('***')) {
        const changeLine = at(lines, i);
        if (changeLine === '*** End of File') {
          isEndOfFile = true;
          i++;
          break;
        }
        if (changeLine.startsWith(' ')) {
          const content = changeLine.substring(1); // keep line: in both
          oldLines.push(content);
          newLines.push(content);
        } else if (changeLine.startsWith('-')) {
          oldLines.push(changeLine.substring(1)); // remove: only in old
        } else if (changeLine.startsWith('+')) {
          newLines.push(changeLine.substring(1)); // add: only in new
        }
        i++;
      }

      chunks.push({
        old_lines: oldLines,
        new_lines: newLines,
        change_context: contextLine || undefined,
        is_end_of_file: isEndOfFile || undefined,
      });
    } else {
      i++;
    }
  }
  return { chunks, nextIdx: i };
}

function parseAddFileContent(lines: readonly string[], startIdx: number): { content: string; nextIdx: number } {
  let content = '';
  let i = startIdx;
  while (i < lines.length && !at(lines, i).startsWith('***')) {
    if (at(lines, i).startsWith('+')) content += `${at(lines, i).substring(1)}\n`;
    i++;
  }
  if (content.endsWith('\n')) content = content.slice(0, -1); // remove trailing newline
  return { content, nextIdx: i };
}

function stripHeredoc(input: string): string {
  // heredoc forms like: cat <<'EOF'\n...\nEOF or <<EOF\n...\nEOF
  const heredocMatch = input.match(/^(?:cat\s+)?<<['"]?(\w+)['"]?\s*\n([\s\S]*?)\n\1\s*$/);
  return heredocMatch ? (heredocMatch[2] as string) : input;
}

export function parsePatch(patchText: string): { hunks: Hunk[] } {
  const cleaned = stripHeredoc(patchText.trim());
  const lines = cleaned.split('\n');
  const hunks: Hunk[] = [];

  const beginMarker = '*** Begin Patch';
  const endMarker = '*** End Patch';
  const beginIdx = lines.findIndex(l => l.trim() === beginMarker);
  const endIdx = lines.findIndex(l => l.trim() === endMarker);
  if (beginIdx === -1 || endIdx === -1 || beginIdx >= endIdx) {
    throw new Error('Invalid patch format: missing Begin/End markers');
  }

  let i = beginIdx + 1;
  while (i < endIdx) {
    const header = parsePatchHeader(lines, i);
    if (!header) {
      i++;
      continue;
    }
    const current = at(lines, i);
    if (current.startsWith('*** Add File:')) {
      const { content, nextIdx } = parseAddFileContent(lines, header.nextIdx);
      hunks.push({ type: 'add', path: header.filePath, contents: content });
      i = nextIdx;
    } else if (current.startsWith('*** Delete File:')) {
      hunks.push({ type: 'delete', path: header.filePath });
      i = header.nextIdx;
    } else if (current.startsWith('*** Update File:')) {
      const { chunks, nextIdx } = parseUpdateFileChunks(lines, header.nextIdx);
      hunks.push({ type: 'update', path: header.filePath, move_path: header.movePath, chunks });
      i = nextIdx;
    } else {
      i++;
    }
  }
  return { hunks };
}

// --- applying the chunks of one Update File hunk ---------------------------------------------------------------------

export function deriveNewContentsFromChunks(
  filePath: string,
  chunks: readonly UpdateFileChunk[],
  originalText: string,
): { readonly content: string; readonly bom: boolean } {
  const originalContent = splitBom(originalText);
  const originalLines = originalContent.text.split('\n');
  // drop the trailing empty element for consistent line counting
  if (originalLines.length > 0 && originalLines[originalLines.length - 1] === '') originalLines.pop();

  const replacements = computeReplacements(originalLines, filePath, chunks);
  const newLines = applyReplacements(originalLines, replacements);
  if (newLines.length === 0 || newLines[newLines.length - 1] !== '') newLines.push(''); // ensure a trailing newline

  const next = splitBom(newLines.join('\n'));
  return { content: next.text, bom: originalContent.bom || next.bom };
}

type Replacement = [number, number, string[]];

function computeReplacements(
  originalLines: readonly string[],
  filePath: string,
  chunks: readonly UpdateFileChunk[],
): Replacement[] {
  const replacements: Replacement[] = [];
  let lineIndex = 0;

  for (const chunk of chunks) {
    if (chunk.change_context) {
      const contextIdx = seekSequence(originalLines, [chunk.change_context], lineIndex);
      if (contextIdx === -1) throw new Error(`Failed to find context '${chunk.change_context}' in ${filePath}`);
      lineIndex = contextIdx + 1;
    }

    // pure addition (no old lines)
    if (chunk.old_lines.length === 0) {
      const insertionIdx =
        originalLines.length > 0 && originalLines[originalLines.length - 1] === ''
          ? originalLines.length - 1
          : originalLines.length;
      replacements.push([insertionIdx, 0, [...chunk.new_lines]]);
      continue;
    }

    let pattern = chunk.old_lines;
    let newSlice = chunk.new_lines;
    let found = seekSequence(originalLines, pattern, lineIndex, chunk.is_end_of_file);

    // retry without the trailing empty line
    if (found === -1 && pattern.length > 0 && pattern[pattern.length - 1] === '') {
      pattern = pattern.slice(0, -1);
      if (newSlice.length > 0 && newSlice[newSlice.length - 1] === '') newSlice = newSlice.slice(0, -1);
      found = seekSequence(originalLines, pattern, lineIndex, chunk.is_end_of_file);
    }

    if (found === -1) throw new Error(`Failed to find expected lines in ${filePath}:\n${chunk.old_lines.join('\n')}`);
    replacements.push([found, pattern.length, [...newSlice]]);
    lineIndex = found + pattern.length;
  }

  replacements.sort((a, b) => a[0] - b[0]);
  return replacements;
}

function applyReplacements(lines: readonly string[], replacements: readonly Replacement[]): string[] {
  const result = [...lines];
  // in reverse, so earlier indexes stay valid
  for (let i = replacements.length - 1; i >= 0; i--) {
    const [startIdx, oldLen, newSegment] = replacements[i] as Replacement;
    result.splice(startIdx, oldLen);
    for (let j = 0; j < newSegment.length; j++) result.splice(startIdx + j, 0, at(newSegment, j));
  }
  return result;
}

/** Unicode punctuation to its ASCII look-alike (Rust `normalize_unicode` in codex apply-patch). */
function normalizeUnicode(str: string): string {
  return str
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[‐‑‒–—―]/g, '-')
    .replace(/…/g, '...')
    .replace(/ /g, ' ');
}

type Comparator = (a: string, b: string) => boolean;

function tryMatch(
  lines: readonly string[],
  pattern: readonly string[],
  startIndex: number,
  compare: Comparator,
  eof: boolean,
): number {
  // an EOF anchor tries the end of the file first
  if (eof) {
    const fromEnd = lines.length - pattern.length;
    if (fromEnd >= startIndex) {
      let matches = true;
      for (let j = 0; j < pattern.length; j++) {
        if (!compare(at(lines, fromEnd + j), at(pattern, j))) {
          matches = false;
          break;
        }
      }
      if (matches) return fromEnd;
    }
  }
  for (let i = startIndex; i <= lines.length - pattern.length; i++) {
    let matches = true;
    for (let j = 0; j < pattern.length; j++) {
      if (!compare(at(lines, i + j), at(pattern, j))) {
        matches = false;
        break;
      }
    }
    if (matches) return i;
  }
  return -1;
}

function seekSequence(lines: readonly string[], pattern: readonly string[], startIndex: number, eof = false): number {
  if (pattern.length === 0) return -1;
  const passes: Comparator[] = [
    (a, b) => a === b, // 1: exact
    (a, b) => a.trimEnd() === b.trimEnd(), // 2: trailing whitespace
    (a, b) => a.trim() === b.trim(), // 3: both ends
    (a, b) => normalizeUnicode(a.trim()) === normalizeUnicode(b.trim()), // 4: unicode punctuation
  ];
  for (const compare of passes) {
    const found = tryMatch(lines, pattern, startIndex, compare, eof);
    if (found !== -1) return found;
  }
  return -1;
}
