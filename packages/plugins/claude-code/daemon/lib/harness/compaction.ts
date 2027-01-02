/**
 * WHAT A CLAUDE FERRET DOES AFTER ITS CONTEXT IS COMPACTED (c58-o13, owner words on !A527: "inject compaction rule to include
 * agenda, tasks features so that they KNOW to re-absorb all the current task and agenda").
 *
 * A compaction keeps a summary and drops the rest, so a ferret can lose its assigned task, its card, its open agenda
 * items and the messages it still owes a reply to. Two hooks in the fixed layer say so, both Claude's own supported
 * mechanism (the owner's v4 setup used the same pair: a `PreCompact` `cat` and a `SessionStart` script):
 *
 * - `PreCompact` (no matcher: manual and auto) prints what the SUMMARY must keep, which Claude takes as the compaction's
 *   custom instructions;
 * - `SessionStart` with the matcher `compact` prints, after the compaction, what to read again; a `SessionStart`
 *   hook's stdout becomes context the ferret reads.
 *
 * The verbs are the ones the 5.0 CLI manifests declare (a CLI test reads the registry and fails on a verb that is not
 * there): `agenda all`, `topic ls`, `topic show`, `agenda show`, `transcript --tail`, `reply`; the first turn is a FILE in the ferret's own session folder, not `logs --turn` (the reader finds no turn in a Claude transcript). The only
 * ferret-specific value is `FY_SESSION_ID`, which every launch hands the pane; nothing secret is read or printed.
 */

import {
  type CompactionExtras,
  type ContextLoss,
  COMPACTION_FOLDER_PLACEHOLDER,
  COMPACTION_KEEP_LINES,
  COMPACTION_REABSORB_LINES,
  COMPACTION_SESSION_PLACEHOLDER,
  FERRET_SESSIONS_FOLDER,
  compactionHasMap,
  compactionKeepLines,
  compactionMapOpening,
  compactionPageTemplate,
  compactionReabsorbTemplate,
} from '@ferretry/core-ferrets/contract';

/** The matcher that fires a `SessionStart` hook only for the start a compaction makes. */
export const CLAUDE_COMPACT_MATCHER = 'compact';

/**
 * The matcher for the start a `/clear` makes. After it the ferret keeps NOTHING of its conversation, and Claude goes on in a NEW
 * conversation file that Ferretry does not follow for every login; this hook does not need it, because it runs in the ferret's own
 * pane (`FY_SESSION_ID`) and asks the daemon by ferret id, whatever the login or the conversation file.
 *
 * There is NO `resume` matcher, on purpose: a resumed conversation (a restart, a copy to another login) comes back WITH everything it
 * held, the earlier page included, so printing it again would double it and say "you lost it" when the ferret did not. A start that
 * finds no conversation to resume is a fresh start, which prints nothing (never on a first start).
 */
export const CLAUDE_CLEAR_MATCHER = 'clear';

/** `printf` argument for the session id: the launch's own, or a plain word when a pane has none. */
const SESSION = '"${FY_SESSION_ID:-<your session id>}"';

/** What the ferret reads again after a compaction: the one text every harness hands its ferret. */
export const CLAUDE_REABSORB_LINES = COMPACTION_REABSORB_LINES;

/** What the summary must keep, printed before the compaction. */
const CLAUDE_KEEP_LINES = COMPACTION_KEEP_LINES;

/** `printf` argument for the ferret's own session folder: `FY_HOME` (every launch hands the pane) + the folder Ferrets keeps sessions in + the id. */
const FOLDER = `"\${FY_HOME:-<your Ferretry home>}/${FERRET_SESSIONS_FOLDER}/\${FY_SESSION_ID:-<your session id>}"`;

const PLACEHOLDERS = new RegExp(`[${COMPACTION_SESSION_PLACEHOLDER}${COMPACTION_FOLDER_PLACEHOLDER}]`, 'gu');

/**
 * The lines as a `printf` format inside single quotes, and its arguments in the order the placeholders stand. The lines can hold the OWNER'S OWN WORDS
 * (a rule in force), so every character `printf` or the shell would read is spelled out: none of them ends the quote or runs anything.
 */
const spell = (lines: readonly string[]): { readonly format: string; readonly args: string } => {
  const text = lines.join('\n');
  const args = [...text.matchAll(PLACEHOLDERS)]
    .map(each => (each[0] === COMPACTION_FOLDER_PLACEHOLDER ? FOLDER : SESSION))
    .join(' ');
  const literal = text
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '%%')
    .replaceAll("'", () => "'\\''")
    .replaceAll('\n', '\\n');
  return { format: literal.replaceAll(PLACEHOLDERS, '%s'), args };
};

const print = (lines: readonly string[]): string => {
  const { format, args } = spell(lines);
  return `printf '${format}\\n' ${args}; exit 0`;
};

export const CLAUDE_KEEP_COMMAND = print(CLAUDE_KEEP_LINES);

/** How long the hook waits for `fy agenda all` before it stops it: the command ends itself at 2.5 s, this is the net for a start that hangs. */
const PAGE_WAIT_SECONDS = 4;

/**
 * Shell words that put what `command` prints into `$page`, empty when it fails or is not done in {@link PAGE_WAIT_SECONDS}. No `timeout` program is
 * needed (a Mac has none): the command runs in the background and a second background job stops it.
 */
const pageOf = (command: string): string =>
  `page=""; out="$(mktemp 2>/dev/null)"; if [ -n "$out" ]; then ${command} >"$out" 2>/dev/null & job=$!; ( trap 'kill $nap; exit' TERM; sleep ${PAGE_WAIT_SECONDS} & nap=$!; wait $nap && kill $job ) >/dev/null 2>&1 & dog=$!; if wait $job; then page="$(cat "$out")"; fi; kill $dog >/dev/null 2>&1; rm -f "$out"; fi`;

/**
 * The text after a compaction. While the agenda is on, Ferretry can print the ferret's topics and items: it asks `fy agenda all`, and prints
 * the re-read lines around the page. A page that is empty, an `fy` that fails or does not answer in
 * {@link PAGE_WAIT_SECONDS} prints today's sentence instead ({@link compactionReabsorbTemplate}). The hook always exits 0, so it
 * never blocks the ferret, and what it prints is plain text (the page's own control characters are already replaced).
 */
const reabsorbCommand = (extras?: readonly CompactionExtras[], cause: ContextLoss = 'compact'): string => {
  const page = compactionPageTemplate(extras, cause);
  const sentence = print(compactionReabsorbTemplate(extras, cause));
  if (page === undefined) return sentence;
  const [head, tail] = [spell(page.before), spell(page.after)];
  return [
    pageOf('fy agenda all'),
    `if [ -n "$page" ]; then printf '${head.format}\\n' ${head.args}; printf '%s\\n' "$page"; printf '${tail.format}\\n' ${tail.args}; exit 0; fi`,
    sentence,
  ].join('; ');
};

/** As many commands as a map can have parts (the daemon hands out no more): each stands for itself, for Claude measures each one's output alone. */
const MAP_PARTS = [1, 2, 3, 4, 5] as const;

/**
 * The map after a compaction, one command a part. Claude Code runs the commands of one hook side by side and hands on at most 10,000 characters of each, so
 * the map comes in parts by size, all of one build. A command with no part prints nothing. Where no map can be had (the daemon is down, an older
 * `fy`), the first command prints today's sentence, so a ferret is never left with nothing. Every one always exits 0.
 */
const mapCommands = (extras: readonly CompactionExtras[], cause: ContextLoss): readonly string[] => {
  const opening = spell([compactionMapOpening(cause)]);
  return MAP_PARTS.map(part =>
    [
      pageOf(`fy map --part ${part}`),
      `if [ -n "$page" ]; then ${part === 1 ? `printf '${opening.format}\\n' ${opening.args}; ` : ''}printf '%s\\n' "$page"; exit 0; fi`,
      part === 1 ? print(compactionReabsorbTemplate(extras, cause)) : 'exit 0',
    ].join('; '),
  );
};

/** The commands of the re-read hook: the map's where this launch has it, else the one that prints what to read again. */
const reabsorbHooks = (extras: readonly CompactionExtras[] | undefined, cause: ContextLoss) =>
  (extras !== undefined && compactionHasMap(extras) ? mapCommands(extras, cause) : [reabsorbCommand(extras, cause)]).map(
    command => ({ type: 'command', command }),
  );

/** The re-read hook with nothing added. */
export const CLAUDE_REABSORB_COMMAND = reabsorbCommand();

/** The same after a `/clear`, opening with the sentence that is true for it. */
export const CLAUDE_CLEAR_COMMAND = reabsorbCommand(undefined, 'clear');

/**
 * The two hooks for ONE launch: the payloads carry what each plugin adds (Board's task, the agenda's items); with none they name no plugin, and
 * without the agenda no page is asked for. Where the map is on, its texts stand in place of all of them.
 */
export const claudeCompactionHooks = (extras?: readonly CompactionExtras[]) => ({
  PreCompact: [{ hooks: [{ type: 'command', command: print(compactionKeepLines(extras)) }] }],
  SessionStart: [
    {
      matcher: CLAUDE_COMPACT_MATCHER,
      hooks: reabsorbHooks(extras, 'compact'),
    },
    {
      matcher: CLAUDE_CLEAR_MATCHER,
      hooks: reabsorbHooks(extras, 'clear'),
    },
  ],
});

/** The hooks with nothing added: what a launch gets while every plugin that adds to them is off. */
export const CLAUDE_COMPACTION_HOOKS = claudeCompactionHooks();
