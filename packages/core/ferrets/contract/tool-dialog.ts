/**
 * THE ROWS OF A CLAUDE "TOOL USE" OR "FETCH" DIALOG, READ AS WHAT A PERSON DECIDES ON.
 *
 * A tool call is allowed on what it GETS. Claude draws the call (its name, then each argument on a row of its own) and, for an MCP
 * tool, a line the SERVER wrote about it. A card that shows the first and the last row only lets every argument between them
 * go unseen, so EVERY row between the title and the question stands on the card, in order, with its line breaks. A row that is cut,
 * folded, hidden or not understood makes the whole not known: no `what`, and a card with no Allow (see `commandNotWhole`).
 * The reader decides; the card and the daemon read the same answer.
 *
 * Shapes read off real panes (`tests/fixtures/permission-prompts/`):
 *
 *   2.1.220   deploy - release(version: "1.2.3") (MCP)      one row: the call with its arguments, then the server's line plain
 *             Ship a release
 *   2.1.281   deploy — Release Tool: (MCP)                  the call, then each argument, then "About the <call>:" and the
 *             version: "1.2.3"                              server's lines after a gutter
 *             About the deploy — Release Tool:
 *             │ Ship a release
 *   2.1.353   demo — Ping Tool: (MCP)                       the call, a fence, the arguments (a long value as rows quoted by a
 *             ╌╌╌                                           bar), a fence, "About the <call>:" with the server's lines, then
 *             title: "A made-up note title"                 Claude's own lines ("Rule … overrides auto mode.",
 *             ╌╌╌                                           "/permissions …")
 *             About the demo — Ping Tool:
 *             │ Send a made-up note
 *             Rule mcp__demo__ping from command line arguments overrides auto mode.
 *   Fetch     url: https://example.com/docs                 every argument, then Claude's own line "Claude wants to fetch…"
 *             prompt: summarise
 *             Claude wants to fetch content from example.com
 *
 * The arguments are read ONLY between the two fences, the server's line ONLY after "About the <this call>:". A value may print a fence
 * or such a header itself, so more than two fences, a second header, or a row after the header that is none of the known lines is
 * not understood. A long value Claude breaks over rows quoted by a bar is never joined (nobody can tell its breaks from the pane's): its
 * rows stand as they are drawn, under a name Claude wrote above them, and the card says before its button that line breaks may differ
 * from what is sent. A value whose name runs or queries what it gets (RUNS_NAME), or whose name cannot be read, is not known
 * whole.
 *
 * PURE AND TOTAL: rows in, a reading out.
 */

/** A card carries at most this many characters of what a call gets, and of what the server and Claude say. */
const WHAT_LIMIT = 500;
const DETAIL_LIMIT = 300;

/** A row of the server's line, or of a long value: Claude draws it after a bar. */
const GUTTER = /^\s*[│|]\s?/u;

/** The dashed rows that fence the arguments. */
const FENCE = /^[╌┄]{20,}$/u;

/** A mark that ROWS are missing: "+3 lines", "↓ 12 more lines", "ctrl+o to expand". It counts ANYWHERE in the dialog. */
const ROWS_MISSING = /\+\s?\d+\s+lines?\b|\bmore\s+lines?\b|ctrl\+o to expand/iu;

/** A mark that part of a row, or of the dialog, is not on the screen: an ellipsis or a mark that rows are missing. */
const FOLD = new RegExp(`…|${ROWS_MISSING.source}`, 'iu');

/** What the server's words are cut to in the card's note when they do not fit, and what says so. */
const SERVER_WORDS_CUT = 200;
const CUT_NOTE = ' … (the rest stands in the terminal)';
/** Every row of the server's words stands behind this mark, so that a row written to look like Claude's own line ("Claude Code says: …") never does. */
const SERVER_MARK = '> ';
const SERVER_PREFIX = 'The server says:\n';

/** The header Claude draws over the server's lines (any call's: a row that reads as one but is not this call's is not understood). */
const ABOUT = /^About (?:the )?.+:$/iu;

/** Claude's own line under a Fetch: it names the host, it is not an argument. */
const FETCH_NOTICE = /^Claude wants to fetch content from \S+$/iu;

/** The row that holds the address (2.1.220 draws `url: "https://…", prompt: "…"` on one row, later versions one row per argument). */
const URL_ROW = /^url:\s*"?https?:\/\/\S+/iu;

/**
 * Claude cuts a long server description itself and says so on a row of its own directly under the server's rows (2.1.353:
 * `(ctrl+o to expand description)`, the last shown description row ending in an ellipsis). It marks the NOTE as cut. It is known
 * in exactly one place, right after the bar rows of the server in the tail of a dialog with the two fences; anywhere else a ctrl+o
 * mark is rows that are missing.
 */
const DESCRIPTION_CUT = /^\(ctrl\+o to expand description\)$/u;

/** Claude's own lines after the call: the rule that overrides auto mode, where to change it, what "don't ask again" covers. */
const HARNESS_ROW = /^(?:Rule .+ overrides auto mode\.|\/permissions to let auto mode decide|[│|]\s*This tool: .+)$/u;

export type ToolDialogReading =
  | {
      readonly sure: true;
      /** The call (its name, MCP suffix removed) and every argument row, line breaks kept. */
      readonly what: string;
      /** What the SERVER says about its tool and what Claude says, each named so; absent when there is none. */
      readonly detail?: string;
      readonly mcp: boolean;
    }
  | {
      readonly sure: false;
      readonly mcp: boolean;
      /** The rows as they stand, the dashed rules and empty rows left out (they carry nothing a person decides on). */
      readonly raw: readonly string[];
      /** A value drawn over several rows: the call and its arguments only, and the card says why only Deny is offered. */
      readonly severalLines?: true;
    };

const blank = (row: string | undefined): boolean => row === undefined || row.trim() === '';

const dropEdgeBlanks = (rows: readonly string[]): string[] => {
  const kept = [...rows];
  while (kept.length > 0 && blank(kept[0])) kept.shift();
  while (kept.length > 0 && blank(kept.at(-1))) kept.pop();
  return kept;
};

/** The rows without the empty ones at either end and without the indent every row shares. */
function steady(rawRows: readonly string[]): string[] {
  const rows = dropEdgeBlanks(rawRows.map(row => row.trimEnd()));
  // The fences run edge to edge, so the indent every OTHER row shares is what Claude drew in front of them.
  const indents = rows.filter(row => !blank(row) && !isFence(row)).map(row => row.length - row.trimStart().length);
  const shared = indents.length === 0 ? 0 : Math.min(...indents);
  return rows.map(row => row.slice(Math.min(shared, row.length - row.trimStart().length)));
}

const unsure = (mcp: boolean, rows: readonly string[]): ToolDialogReading => ({
  sure: false,
  mcp,
  raw: rows.filter(row => !isFence(row) && !blank(row)),
});

/** What the card says where a value of several lines leaves only Deny: the true reason, not a cut. */
export const SEVERAL_LINES =
  'This value has several lines, and Ferretry cannot tell yet if they are shown exactly: allow it in the terminal, or deny it here.';

/**
 * What every surface says of a question that cannot be answered NOW because the message box holds unsent text (`blockedBy:
 * 'text-in-box'`): the card, the answer route's refusal. Nothing is pressed for it — Escape would go into the box.
 */
export const TEXT_IN_BOX = 'There is unsent text in the box. Send or clear it in the terminal, then answer here.';

const isFence = (row: string): boolean => FENCE.test(row.trim());

/** Two or more bar rows in a row: a long value broken over rows (a Fetch's address may not be, whatever its name). */
const hasBrokenValue = (rows: readonly string[]): boolean =>
  rows.some((row, index) => GUTTER.test(row) && GUTTER.test(rows[index + 1] ?? ''));

/** The name of a value Claude broke over bar rows: a row of its own above them. */
const VALUE_NAME = /^([A-Za-z_][\w.-]*):$/u;

/** Names whose value RUNS or is queried: its line breaks decide what is done, so a broken one is never allowed (any case, any prefix). */
const RUNS_NAME =
  /(?:commands?|cmds?|scripts?|code|sql|quer(?:y|ies)|statements?|js|javascript|python|bash|shell|expression|program|source|eval|exec)$/iu;

/** What the card says before its button when a value stands broken over rows. */
const BREAKS_NOTE = 'Line breaks may differ from what is sent.';

/**
 * Whether a long value stands broken over bar rows (two or more in a row, shown as they are drawn and never joined): `false` when
 * none does, `true` when each such value has a name Claude wrote above it that is not one of {@link RUNS_NAME}, and `undefined`
 * (not known whole) when one has no readable name or is a command, script, code or query.
 */
function brokenValues(rows: readonly string[]): boolean | undefined {
  let broken = false;
  for (const [index, row] of rows.entries()) {
    if (!GUTTER.test(row) || !GUTTER.test(rows[index + 1] ?? '') || GUTTER.test(rows[index - 1] ?? '')) continue;
    const name = VALUE_NAME.exec(rows[index - 1] ?? '')?.[1];
    if (name === undefined || RUNS_NAME.test(name)) return undefined;
    broken = true;
  }
  return broken;
}

/** The named lines of the server and of Claude, as the card's note. */
function noteOf(
  said: readonly string[],
  harness: readonly string[],
  mayCut = false,
  claudeCut = false,
  lead?: string,
): string | undefined | null {
  const claude =
    harness.length === 0 ? undefined : `Claude Code says: ${harness.map(row => row.replace(GUTTER, '')).join('\n')}`;
  let server = said.length === 0 ? undefined : said.map(row => `${SERVER_MARK}${row}`.trimEnd()).join('\n');
  // With the two fences the server's words may be cut (they decide nothing: the arguments are what is allowed), Claude's own
  // lines are kept whole beside them. null: Claude's lines alone leave no room, so the note is not known.
  if (mayCut && server !== undefined) {
    const aside = (lead === undefined ? 0 : lead.length + 2) + (claude === undefined ? 0 : claude.length + 2);
    const keep = Math.min(SERVER_WORDS_CUT, DETAIL_LIMIT - aside - SERVER_PREFIX.length - CUT_NOTE.length);
    // Claude's own cut of the description is said too, so the note never reads as the server's whole text.
    if (claudeCut || server.length + SERVER_PREFIX.length + aside > DETAIL_LIMIT) {
      if (keep < 20) return null;
      server = `${server.length > keep ? server.slice(0, keep).trimEnd() : server}${CUT_NOTE}`;
    }
  }
  const parts = [lead, server === undefined ? undefined : `${SERVER_PREFIX}${server}`, claude].filter(
    part => part !== undefined,
  );
  return parts.length === 0 ? undefined : parts.join('\n\n');
}

/** Claude's own lines at the end, taken off the rows (the rows that are left are the call and what it gets). */
function takeHarness(rows: string[]): string[] {
  const harness: string[] = [];
  while (rows.length > 0 && (blank(rows.at(-1)) || HARNESS_ROW.test((rows.at(-1) as string).trim()))) {
    const row = rows.pop() as string;
    if (!blank(row)) harness.unshift(row.trim());
  }
  return harness;
}

/** A "Tool use" dialog: the call, its arguments, and for an MCP tool what the server says. */
export function readToolUse(rawRows: readonly string[]): ToolDialogReading {
  const rows = steady(rawRows);
  const call = rows[0];
  if (call === undefined) return unsure(false, rows);
  const mcp = /\(MCP\)\s*$/u.test(call);
  const name = call.replace(/\s*\(MCP\)\s*$/u, '').replace(/:$/u, '');
  const body = rows.slice(1);
  const fences = body.flatMap((row, index) => (isFence(row) ? [index] : []));
  if (fences.length !== 0 && fences.length !== 2) return unsure(mcp, rows);
  // A mark that rows are missing counts anywhere: a value that prints a fence and a header could else push the real rest out of
  // sight. The one row let through here is Claude's own "(ctrl+o to expand description)" in the tail; where it may stand is checked below.
  const tailFrom = fences.length === 2 ? (fences[1] as number) + 1 : body.length;
  const missing = (row: string, index: number): boolean =>
    ROWS_MISSING.test(row) && !(index >= tailFrom && DESCRIPTION_CUT.test(row.trim()));
  if (name === '' || ROWS_MISSING.test(call) || body.some(missing)) return unsure(mcp, rows);
  const header = `About the ${name}:`;
  let args: string[];
  let tail: string[];
  if (fences.length === 2) {
    // The arguments sit between the two fences and nowhere else: nothing may stand between the call and the first one.
    if (!body.slice(0, fences[0]).every(blank)) return unsure(mcp, rows);
    args = body.slice((fences[0] as number) + 1, fences[1]);
    tail = body.slice((fences[1] as number) + 1);
  } else {
    const at = body.findIndex(row => row.trim() === header);
    // With no fences nothing tells an argument from a header: a row that reads as one but is not THIS call's is not understood.
    if (body.some((row, index) => index !== at && ABOUT.test(row.trim()))) return unsure(mcp, rows);
    args = at < 0 ? body : body.slice(0, at);
    tail = at < 0 ? [] : body.slice(at);
  }
  const fenced = fences.length === 2;
  // The call and what it GETS may not be cut or folded. With the two fences, the tail is the server's and Claude's own words: an
  // ellipsis there only shortens the note. Without fences nothing tells where the arguments end, so every row counts.
  if (call.includes('…') || (fenced ? args : body).some(row => FOLD.test(row))) return unsure(mcp, rows);
  const harness = takeHarness(tail);
  const said: string[] = [];
  const rest = dropEdgeBlanks(tail);
  // Known only directly after the server's bar rows (never before the header, never after Claude's other lines).
  const claudeCut = fenced && rest.length > 2 && DESCRIPTION_CUT.test((rest.at(-1) as string).trim());
  if (claudeCut) rest.pop();
  if (rest.length > 0) {
    // Only the server's line may stand here, under the header that names THIS call.
    if (rest[0] !== header || rest.length < 2 || !rest.slice(1).every(row => GUTTER.test(row)))
      return unsure(mcp, rows);
    said.push(...rest.slice(1).map(row => row.replace(GUTTER, '')));
  }
  const shown = dropEdgeBlanks(args);
  const broken = brokenValues(shown);
  // A value of several rows that is not allowed (its name cannot be read, or it is the name of a program that runs it): only Deny,
  // and the card says the true reason. The call and its arguments are what is allowed: they are the rows kept, whole.
  if (broken === undefined)
    return { sure: false, mcp, raw: [call, ...shown.filter(row => !blank(row))], severalLines: true };
  const what = [name, ...shown].join('\n');
  const detail = noteOf(said, harness, fenced, claudeCut, broken ? BREAKS_NOTE : undefined);
  if (detail === null || what.length > WHAT_LIMIT || (detail?.length ?? 0) > DETAIL_LIMIT) return unsure(mcp, rows);
  return { sure: true, what, ...(detail === undefined ? {} : { detail }), mcp };
}

/** A "Fetch" dialog: every argument row (the address, the prompt), and Claude's own line left out. */
export function readFetch(rawRows: readonly string[]): ToolDialogReading {
  const rows = steady(rawRows);
  if (rows.some(row => FOLD.test(row))) return unsure(false, rows);
  const fences = rows.filter(isFence).length;
  if (fences !== 0 && fences !== 2) return unsure(false, rows);
  const notices = rows.filter(row => FETCH_NOTICE.test(row.trim()));
  const kept = rows.filter(row => !FETCH_NOTICE.test(row.trim()) && !isFence(row));
  const harness = takeHarness(kept);
  const args = dropEdgeBlanks(kept);
  // One address, on a row of its own, whole; and the notice (if Claude drew one) is the last row, or stands before Claude's own lines.
  const addresses = args.filter(row => /^url:/iu.test(row));
  const noticeLast =
    notices.length === 0 ||
    (notices.length === 1 && rows.indexOf(notices[0] as string) > rows.lastIndexOf(args.at(-1) as string));
  if (addresses.length !== 1 || !URL_ROW.test(addresses[0] as string) || !noticeLast || hasBrokenValue(args))
    return unsure(false, rows);
  const what = args.join('\n');
  const detail = noteOf([], harness);
  if (detail === null || what.length > WHAT_LIMIT || (detail?.length ?? 0) > DETAIL_LIMIT) return unsure(false, rows);
  return { sure: true, what, ...(detail === undefined ? {} : { detail }), mcp: false };
}
