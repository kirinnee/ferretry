/** What tmux can compare in the very command that writes (copied from the input target). */
export interface WriteGuard {
  readonly panePid: number;
  readonly command: string;
  readonly cursorRow: number;
  readonly session?: string;
  readonly sessionCreated?: number;
  /**
   * Text that must STILL be on the pane's screen when the write runs: tmux searches the screen for each in the write
   * itself (`#{C:...}`), so a screen redrawn between the caller's last look and the write writes nothing.
   */
  readonly onScreen?: readonly string[];
  /**
   * WHOLE rows of the screen (box sides and blanks aside) that must still be there when the write runs: tmux matches each as
   * an anchored regular expression in the write itself, so a line that merely starts with one, or holds it in the middle, does
   * not count. Unlike `onScreen`, a row may hold a comma or any other character the format language owns: they are escaped.
   */
  readonly onScreenRows?: readonly string[];
}

/** A name tmux may safely compare in a format string. */
const PINNABLE_COMMAND = /^[A-Za-z0-9._:+@ -]+$/u;
/** Screen text tmux may safely search for inside a format: no format, glob or escape characters of its own. */
const SEARCHABLE_TEXT = /^[^,}#*?[\]\\\n]+$/u;
export const GUARD_REFUSED = 'fy-input-guard-refused';
/** A row tmux can be asked to find whole: one printable line, not blank, and short enough to be a dialog row. */
const SEARCHABLE_ROW = /^(?=.*\S)\P{Cc}{1,200}$/u;
/** The edge of a dialog's row: blanks, and the box side a bordered dialog draws. */
const ROW_EDGE = '[[:space:]│|]*';

/** A row as one anchored regular expression for `#{C/r:...}`, its regex and format characters escaped. */
function wholeRowSearch(row: string): string {
  const pattern = `^${ROW_EDGE}${row.replace(/[\\^$.|?*+()[\]{}]/gu, '\\$&')}${ROW_EDGE}$`;
  return `#{C/r:${pattern.replace(/[#,}]/gu, '#$&')}}`;
}

/** Compare and enqueue in the same tmux command; a refused predicate writes nothing. */
export function guardedWriteArguments(paneId: string, guard: WriteGuard, write: string): readonly string[] | undefined {
  if (
    !PINNABLE_COMMAND.test(guard.command) ||
    !/^%(?:0|[1-9][0-9]*)$/u.test(paneId) ||
    !Number.isSafeInteger(guard.panePid) ||
    guard.panePid <= 0 ||
    !Number.isSafeInteger(guard.cursorRow) ||
    guard.cursorRow < 0 ||
    (guard.onScreen ?? []).some(text => !SEARCHABLE_TEXT.test(text)) ||
    (guard.onScreenRows ?? []).some(row => !SEARCHABLE_ROW.test(row)) ||
    (guard.session !== undefined && !PINNABLE_COMMAND.test(guard.session)) ||
    (guard.sessionCreated !== undefined && (!Number.isSafeInteger(guard.sessionCreated) || guard.sessionCreated <= 0))
  )
    return undefined;
  const condition = [
    `#{==:#{pane_id},${paneId}}`,
    `#{==:#{pane_pid},${guard.panePid}}`,
    `#{==:#{pane_current_command},${guard.command}}`,
    `#{==:#{cursor_y},${guard.cursorRow}}`,
    '#{==:#{pane_dead},0}',
    ...(guard.session === undefined ? [] : [`#{==:#{session_name},${guard.session}}`]),
    ...(guard.sessionCreated === undefined ? [] : [`#{==:#{session_created},${guard.sessionCreated}}`]),
    ...(guard.onScreen ?? []).map(text => `#{C:${text}}`),
    ...(guard.onScreenRows ?? []).map(wholeRowSearch),
  ].reduce((left, right) => `#{&&:${left},${right}}`);
  return ['if-shell', '-F', '-t', paneId, condition, write, `display-message -p ${GUARD_REFUSED}`];
}
