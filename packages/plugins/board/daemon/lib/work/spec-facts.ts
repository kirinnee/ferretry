/**
 * WHAT A SPEC'S `Proven check` SAYS (Work wiring E14): two facts read from the spec's own text, through the one section reader
 * the spec contract and the round runner use (`specSection`, `specSectionList`), so none of them can disagree about what a
 * heading is. Both are total: a missing, empty or odd spec answers `false`, which is the safe side (a person moves the task).
 *
 * - {@link hasProvenCheck}: the spec has a proof check, so a make task is `proven` after `built` (part A's `hasProvenCheck`).
 *   The template tells the writer to "say none if none", and a section that says only that has no check.
 * - {@link provenCheckNames}: the check names THIS watch task (`&F12`), so only that watch's quiet window may prove the task.
 */
import { specSection, specSectionList, type TaskId } from '../../../contract/index.ts';

/** The words a section says when there is no check: `none`, `no`, `n/a`, a final full stop allowed, case-blind. */
const NO_CHECK = /^(?:none|no|n\/a)\.?$/iu;

/** A list marker at the start of the only line of a section (`- none`). */
const MARKER = /^(?:[-*+]|[0-9]{1,9}[.)])[ \t]+/u;

const SECTION = 'Proven check';

/** Whether the spec has a proof check: the section is there, says something, and does not say `none`. */
export const hasProvenCheck = (markdown: string | undefined): boolean => {
  if (markdown === undefined) return false;
  const text = specSection(markdown, SECTION)?.trim();
  return text !== undefined && text !== '' && !NO_CHECK.test(text.replace(MARKER, '').trim());
};

/**
 * Whether the `Proven check` names the watch task `watch` as `&F12`. A longer id is another task (`&F123` does not name `&F12`),
 * text inside a code fence is example and never counts, and a task is named only by its id sigil, never by a title.
 */
export const provenCheckNames = (markdown: string | undefined, watch: TaskId): boolean => {
  if (markdown === undefined) return false;
  const list = specSectionList(markdown, SECTION);
  if (list === undefined) return false;
  const named = new RegExp(`(?<![A-Za-z0-9&])&${watch}(?![A-Za-z0-9])`, 'u');
  return [...list.items.map(item => item.text), ...list.details, ...list.prose].some(line => named.test(line));
};
