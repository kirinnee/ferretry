/** One way to read a diff, for every place that shows one: its lines, the reader's choices, and letters nobody sees made visible. */
export { type DiffHunk, type DiffLine, type DiffSide, findLine, type ParsedPatch, parsePatch } from './diff-hunks.ts';
export { DiffLines, FIRST_LINES } from './diff-lines.tsx';
export type { LineAt, LineExtras } from './diff-rows.tsx';
export { diffView, useDiffView, useSplitRoom } from './diff-view.ts';
export { DiffViewBar } from './diff-view-bar.tsx';
export { hasControls, VisibleRuns, VisibleText, writtenOut } from './visible-text.tsx';
