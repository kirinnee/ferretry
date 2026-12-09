// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/tool/edit.ts (the
// replacer chain, lines 222-737) — MIT, Copyright (c) 2025 opencode. Upstream credits the approaches to
// cline/cline evals/diff-edits and google-gemini/gemini-cli editCorrector. Changes: pure functions only (no Effect, no
// tool wiring); `noUncheckedIndexedAccess`-safe indexing; the chain order, thresholds and error texts are unchanged.
import { ToolError } from './errors';

export type Replacer = (content: string, find: string) => Generator<string, void, unknown>;

// Similarity thresholds for block anchor fallback matching
const SINGLE_CANDIDATE_SIMILARITY_THRESHOLD = 0.65;
const MULTIPLE_CANDIDATES_SIMILARITY_THRESHOLD = 0.65;

const line = (lines: readonly string[], index: number): string => lines[index] ?? '';

/** Levenshtein distance algorithm implementation */
function levenshtein(a: string, b: string): number {
  if (a === '' || b === '') return Math.max(a.length, b.length);
  const matrix: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  const cell = (i: number, j: number): number => matrix[i]?.[j] ?? 0;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      (matrix[i] as number[])[j] = Math.min(cell(i - 1, j) + 1, cell(i, j - 1) + 1, cell(i - 1, j - 1) + cost);
    }
  }
  return cell(a.length, b.length);
}

/** 1. exact */
export const SimpleReplacer: Replacer = function* (_content, find) {
  yield find;
};

/** 2. every line equal after trimming both ends */
export const LineTrimmedReplacer: Replacer = function* (content, find) {
  const originalLines = content.split('\n');
  const searchLines = find.split('\n');
  if (searchLines[searchLines.length - 1] === '') searchLines.pop();

  for (let i = 0; i <= originalLines.length - searchLines.length; i++) {
    let matches = true;
    for (let j = 0; j < searchLines.length; j++) {
      if (line(originalLines, i + j).trim() !== line(searchLines, j).trim()) {
        matches = false;
        break;
      }
    }
    if (matches) {
      let matchStartIndex = 0;
      for (let k = 0; k < i; k++) matchStartIndex += line(originalLines, k).length + 1;
      let matchEndIndex = matchStartIndex;
      for (let k = 0; k < searchLines.length; k++) {
        matchEndIndex += line(originalLines, i + k).length;
        if (k < searchLines.length - 1) matchEndIndex += 1; // newline except after the last line
      }
      yield content.substring(matchStartIndex, matchEndIndex);
    }
  }
};

function blockSimilarity(
  originalLines: readonly string[],
  searchLines: readonly string[],
  startLine: number,
  actualBlockSize: number,
  early: boolean,
): number {
  const searchBlockSize = searchLines.length;
  let similarity = 0;
  const linesToCheck = Math.min(searchBlockSize - 2, actualBlockSize - 2); // middle lines only
  if (linesToCheck <= 0) return 1.0; // no middle lines to compare: accept on the anchors
  for (let j = 1; j < searchBlockSize - 1 && j < actualBlockSize - 1; j++) {
    const originalLine = line(originalLines, startLine + j).trim();
    const searchLine = line(searchLines, j).trim();
    const maxLen = Math.max(originalLine.length, searchLine.length);
    if (maxLen === 0) continue;
    const distance = levenshtein(originalLine, searchLine);
    if (early) {
      similarity += (1 - distance / maxLen) / linesToCheck;
      if (similarity >= SINGLE_CANDIDATE_SIMILARITY_THRESHOLD) break; // exit early once the threshold is reached
    } else {
      similarity += 1 - distance / maxLen;
    }
  }
  return early ? similarity : similarity / linesToCheck;
}

function spanOf(content: string, originalLines: readonly string[], startLine: number, endLine: number): string {
  let matchStartIndex = 0;
  for (let k = 0; k < startLine; k++) matchStartIndex += line(originalLines, k).length + 1;
  let matchEndIndex = matchStartIndex;
  for (let k = startLine; k <= endLine; k++) {
    matchEndIndex += line(originalLines, k).length;
    if (k < endLine) matchEndIndex += 1;
  }
  return content.substring(matchStartIndex, matchEndIndex);
}

/** 3. first and last line anchor a block; the middle may differ (Levenshtein similarity ≥ 0.65) */
export const BlockAnchorReplacer: Replacer = function* (content, find) {
  const originalLines = content.split('\n');
  const searchLines = find.split('\n');
  if (searchLines.length < 3) return;
  if (searchLines[searchLines.length - 1] === '') searchLines.pop();

  const firstLineSearch = line(searchLines, 0).trim();
  const lastLineSearch = line(searchLines, searchLines.length - 1).trim();
  const searchBlockSize = searchLines.length;
  const maxLineDelta = Math.max(1, Math.floor(searchBlockSize * 0.25));

  // Collect all candidate positions where both anchors match
  const candidates: Array<{ startLine: number; endLine: number }> = [];
  for (let i = 0; i < originalLines.length; i++) {
    if (line(originalLines, i).trim() !== firstLineSearch) continue;
    for (let j = i + 2; j < originalLines.length; j++) {
      if (line(originalLines, j).trim() === lastLineSearch) {
        const actualBlockSize = j - i + 1;
        if (Math.abs(actualBlockSize - searchBlockSize) <= maxLineDelta) candidates.push({ startLine: i, endLine: j });
        break; // only the first occurrence of the last line
      }
    }
  }
  if (candidates.length === 0) return;

  // Single candidate: relaxed threshold
  if (candidates.length === 1) {
    const { startLine, endLine } = candidates[0] as { startLine: number; endLine: number };
    const similarity = blockSimilarity(originalLines, searchLines, startLine, endLine - startLine + 1, true);
    if (similarity >= SINGLE_CANDIDATE_SIMILARITY_THRESHOLD) yield spanOf(content, originalLines, startLine, endLine);
    return;
  }

  // Several candidates: the most similar one
  let bestMatch: { startLine: number; endLine: number } | null = null;
  let maxSimilarity = -1;
  for (const candidate of candidates) {
    const similarity = blockSimilarity(
      originalLines,
      searchLines,
      candidate.startLine,
      candidate.endLine - candidate.startLine + 1,
      false,
    );
    if (similarity > maxSimilarity) {
      maxSimilarity = similarity;
      bestMatch = candidate;
    }
  }
  if (maxSimilarity >= MULTIPLE_CANDIDATES_SIMILARITY_THRESHOLD && bestMatch) {
    yield spanOf(content, originalLines, bestMatch.startLine, bestMatch.endLine);
  }
};

/** 4. runs of whitespace collapse to one space */
export const WhitespaceNormalizedReplacer: Replacer = function* (content, find) {
  const normalizeWhitespace = (text: string) => text.replace(/\s+/g, ' ').trim();
  const normalizedFind = normalizeWhitespace(find);

  // single-line matches
  const lines = content.split('\n');
  for (const original of lines) {
    if (normalizeWhitespace(original) === normalizedFind) {
      yield original;
    } else {
      // only check for substring matches if the full line doesn't match
      const normalizedLine = normalizeWhitespace(original);
      if (normalizedLine.includes(normalizedFind)) {
        // find the actual substring in the original line that matches
        const words = find.trim().split(/\s+/);
        if (words.length > 0) {
          const pattern = words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
          try {
            const match = original.match(new RegExp(pattern));
            if (match) yield match[0];
          } catch {
            // invalid regex pattern, skip
          }
        }
      }
    }
  }

  // multi-line matches
  const findLines = find.split('\n');
  if (findLines.length > 1) {
    for (let i = 0; i <= lines.length - findLines.length; i++) {
      const block = lines.slice(i, i + findLines.length);
      if (normalizeWhitespace(block.join('\n')) === normalizedFind) yield block.join('\n');
    }
  }
};

/** 5. the common leading indentation is ignored */
export const IndentationFlexibleReplacer: Replacer = function* (content, find) {
  const removeIndentation = (text: string) => {
    const lines = text.split('\n');
    const nonEmptyLines = lines.filter(l => l.trim().length > 0);
    if (nonEmptyLines.length === 0) return text;
    const minIndent = Math.min(
      ...nonEmptyLines.map(l => {
        const match = l.match(/^(\s*)/);
        return match ? (match[1] as string).length : 0;
      }),
    );
    return lines.map(l => (l.trim().length === 0 ? l : l.slice(minIndent))).join('\n');
  };

  const normalizedFind = removeIndentation(find);
  const contentLines = content.split('\n');
  const findLines = find.split('\n');
  for (let i = 0; i <= contentLines.length - findLines.length; i++) {
    const block = contentLines.slice(i, i + findLines.length).join('\n');
    if (removeIndentation(block) === normalizedFind) yield block;
  }
};

/** 6. `\n`, `\t`, `\"` … written as escapes by the model match their real characters */
export const EscapeNormalizedReplacer: Replacer = function* (content, find) {
  const unescapeString = (str: string): string =>
    str.replace(/\\(n|t|r|'|"|`|\\|\n|\$)/g, (match, capturedChar: string) => {
      switch (capturedChar) {
        case 'n':
          return '\n';
        case 't':
          return '\t';
        case 'r':
          return '\r';
        case "'":
          return "'";
        case '"':
          return '"';
        case '`':
          return '`';
        case '\\':
          return '\\';
        case '\n':
          return '\n';
        case '$':
          return '$';
        default:
          return match;
      }
    });

  const unescapedFind = unescapeString(find);
  if (content.includes(unescapedFind)) yield unescapedFind; // direct match with the unescaped find string

  // also: escaped versions in the content that match the unescaped find
  const lines = content.split('\n');
  const findLines = unescapedFind.split('\n');
  for (let i = 0; i <= lines.length - findLines.length; i++) {
    const block = lines.slice(i, i + findLines.length).join('\n');
    if (unescapeString(block) === unescapedFind) yield block;
  }
};

/** 9. every exact occurrence (lets `replace` decide by `replaceAll`) */
export const MultiOccurrenceReplacer: Replacer = function* (content, find) {
  let startIndex = 0;
  for (;;) {
    const index = content.indexOf(find, startIndex);
    if (index === -1) break;
    yield find;
    startIndex = index + find.length;
  }
};

/** 7. the find text without its leading/trailing whitespace */
export const TrimmedBoundaryReplacer: Replacer = function* (content, find) {
  const trimmedFind = find.trim();
  if (trimmedFind === find) return; // already trimmed, nothing new to try
  if (content.includes(trimmedFind)) yield trimmedFind;

  const lines = content.split('\n');
  const findLines = find.split('\n');
  for (let i = 0; i <= lines.length - findLines.length; i++) {
    const block = lines.slice(i, i + findLines.length).join('\n');
    if (block.trim() === trimmedFind) yield block;
  }
};

/** 8. first/last line anchors + at least half of the middle lines equal */
export const ContextAwareReplacer: Replacer = function* (content, find) {
  const findLines = find.split('\n');
  if (findLines.length < 3) return; // need at least 3 lines to have meaningful context
  if (findLines[findLines.length - 1] === '') findLines.pop();

  const contentLines = content.split('\n');
  const firstLine = line(findLines, 0).trim();
  const lastLine = line(findLines, findLines.length - 1).trim();

  for (let i = 0; i < contentLines.length; i++) {
    if (line(contentLines, i).trim() !== firstLine) continue;
    for (let j = i + 2; j < contentLines.length; j++) {
      if (line(contentLines, j).trim() === lastLine) {
        const blockLines = contentLines.slice(i, j + 1);
        const block = blockLines.join('\n');
        // the middle must be reasonably similar (at least 50% of non-empty lines equal when trimmed)
        if (blockLines.length === findLines.length) {
          let matchingLines = 0;
          let totalNonEmptyLines = 0;
          for (let k = 1; k < blockLines.length - 1; k++) {
            const blockLine = line(blockLines, k).trim();
            const findLine = line(findLines, k).trim();
            if (blockLine.length > 0 || findLine.length > 0) {
              totalNonEmptyLines++;
              if (blockLine === findLine) matchingLines++;
            }
          }
          if (totalNonEmptyLines === 0 || matchingLines / totalNonEmptyLines >= 0.5) {
            yield block;
            break; // only the first occurrence
          }
        }
        break;
      }
    }
  }
};

/** The chain, in upstream's order. Index 0..8 = strategies 1..9 above. */
export const REPLACERS: readonly Replacer[] = [
  SimpleReplacer,
  LineTrimmedReplacer,
  BlockAnchorReplacer,
  WhitespaceNormalizedReplacer,
  IndentationFlexibleReplacer,
  EscapeNormalizedReplacer,
  TrimmedBoundaryReplacer,
  ContextAwareReplacer,
  MultiOccurrenceReplacer,
];

export function isDisproportionateMatch(search: string, oldString: string): boolean {
  const oldLines = oldString.split('\n').length;
  const searchLines = search.split('\n').length;
  if (searchLines >= Math.max(oldLines + 3, oldLines * 2)) return true;
  if (oldLines === 1) return false;
  return search.trim().length > Math.max(oldString.trim().length + 500, oldString.trim().length * 4);
}

/** Which replacer produced the edit — for the replacer corpus tests. */
export function replaceWith(
  content: string,
  oldString: string,
  newString: string,
  replaceAll = false,
  chain: readonly Replacer[] = REPLACERS,
): { readonly content: string; readonly replacer: number } {
  if (oldString === newString) throw new ToolError('No changes to apply: oldString and newString are identical.');
  if (oldString === '') {
    throw new ToolError(
      'oldString cannot be empty when editing an existing file. Provide the exact text to replace, or use write for an intentional full-file replacement.',
    );
  }

  let notFound = true;
  for (const [position, replacer] of chain.entries()) {
    for (const search of replacer(content, oldString)) {
      const index = content.indexOf(search);
      if (index === -1) continue;
      notFound = false;
      if (isDisproportionateMatch(search, oldString)) {
        throw new ToolError(
          'Refusing replacement because the matched span is much larger than oldString. Re-read the file and provide the full exact oldString for the intended replacement.',
        );
      }
      if (replaceAll) return { content: content.replaceAll(search, newString), replacer: position };
      const lastIndex = content.lastIndexOf(search);
      if (index !== lastIndex) continue;
      return {
        content: content.substring(0, index) + newString + content.substring(index + search.length),
        replacer: position,
      };
    }
  }

  if (notFound) {
    throw new ToolError(
      'Could not find oldString in the file. It must match exactly, including whitespace, indentation, and line endings.',
    );
  }
  throw new ToolError(
    'Found multiple matches for oldString. Provide more surrounding context to make the match unique.',
  );
}

export function replace(content: string, oldString: string, newString: string, replaceAll = false): string {
  return replaceWith(content, oldString, newString, replaceAll).content;
}
