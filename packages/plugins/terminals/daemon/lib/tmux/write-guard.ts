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
  /** When set, the exact screen the caller proved (`ScreenPin`), compared by tmux in the write itself. */
  readonly pin?: ScreenPin;
}

/** One screen row as the caller read it: its 0-based row and its whole text, trailing blanks aside. */
export interface ScreenRow {
  readonly row: number;
  readonly text: string;
}

/**
 * The screen a write is allowed onto, compared by tmux IN the write (never by a read before it): the pane is not in a
 * mode (copy mode or a chooser takes keys meant for the program), the cursor is exactly where the caller saw it, and
 * every listed row is EXACTLY the text the caller read — each row's regular expression must first match on that very
 * row (`#{C/r:...}` answers the first matching row, so a row whose text also appears higher up cannot be pinned, and
 * the caller must not ask to). A person's edit drawn anywhere in those rows, even one that kept the cursor's row, makes
 * the write answer refused and type nothing.
 */
export interface ScreenPin {
  readonly cursorColumn: number;
  readonly cursorRow: number;
  readonly rows: readonly ScreenRow[];
}

/** A name tmux may safely compare in a format string. */
const PINNABLE_COMMAND = /^[A-Za-z0-9._:+@ -]+$/u;
/** Screen text tmux may safely search for inside a format: no format, glob or escape characters of its own. */
const SEARCHABLE_TEXT = /^[^,}#*?[\]\\\n]+$/u;
/** A row a pin may name: some visible text and no control character (a capture never holds one). */
const PINNABLE_ROW = /^(?=.*\S)[^\p{Cc}]+$/u;
export const GUARD_REFUSED = 'fy-input-guard-refused';

/**
 * A row's text as an anchored POSIX extended regular expression inside a tmux format: every regex metacharacter
 * backslash-escaped, then tmux's own `#`, `,` and `}` escaped for the format (`##`, `#,`, `#}`; measured on tmux 3.8).
 */
function pinnedRowPattern(text: string): string {
  const regex = text.trimEnd().replace(/[.[\]()*+?{}|^$\\]/gu, character => `\\${character}`);
  return `^${regex.replace(/[#,}]/gu, character => `#${character}`)}$`;
}

/** Whether a pin can be compared by tmux at all: whole numbers, and rows tmux can be asked to match. */
function pinnable(pin: ScreenPin): boolean {
  return (
    Number.isSafeInteger(pin.cursorColumn) &&
    pin.cursorColumn >= 0 &&
    Number.isSafeInteger(pin.cursorRow) &&
    pin.cursorRow >= 0 &&
    pin.rows.length > 0 &&
    pin.rows.every(({ row, text }) => Number.isSafeInteger(row) && row >= 0 && PINNABLE_ROW.test(text))
  );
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
    (guard.pin !== undefined && !pinnable(guard.pin)) ||
    (guard.session !== undefined && !PINNABLE_COMMAND.test(guard.session)) ||
    (guard.sessionCreated !== undefined && (!Number.isSafeInteger(guard.sessionCreated) || guard.sessionCreated <= 0))
  )
    return undefined;
  const pin = guard.pin;
  const condition = [
    `#{==:#{pane_id},${paneId}}`,
    `#{==:#{pane_pid},${guard.panePid}}`,
    `#{==:#{pane_current_command},${guard.command}}`,
    `#{==:#{cursor_y},${guard.cursorRow}}`,
    '#{==:#{pane_dead},0}',
    ...(guard.session === undefined ? [] : [`#{==:#{session_name},${guard.session}}`]),
    ...(guard.sessionCreated === undefined ? [] : [`#{==:#{session_created},${guard.sessionCreated}}`]),
    ...(guard.onScreen ?? []).map(text => `#{C:${text}}`),
    ...(pin === undefined
      ? []
      : [
          '#{==:#{pane_in_mode},0}',
          `#{==:#{cursor_x},${pin.cursorColumn}}`,
          `#{==:#{cursor_y},${pin.cursorRow}}`,
          ...pin.rows.map(({ row, text }) => `#{==:#{C/r:${pinnedRowPattern(text)}},${row + 1}}`),
        ]),
  ].reduce((left, right) => `#{&&:${left},${right}}`);
  return ['if-shell', '-F', '-t', paneId, condition, write, `display-message -p ${GUARD_REFUSED}`];
}
