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
 * there): `agenda all`, `topic ls`, `topic show`, `topic agenda show`, `agenda ls`, `agenda show`, `logs --turn`, `transcript --tail`, `reply`. The only
 * ferret-specific value is `FY_SESSION_ID`, which every launch hands the pane; nothing secret is read or printed.
 */

import {
  type CompactionExtras,
  COMPACTION_KEEP_LINES,
  COMPACTION_REABSORB_LINES,
  compactionKeepLines,
  compactionPageTemplate,
  compactionReabsorbTemplate,
} from '@ferretry/core-ferrets/contract';

/** The matcher that fires a `SessionStart` hook only for the start a compaction makes. */
export const CLAUDE_COMPACT_MATCHER = 'compact';

/** `printf` argument for the session id: the launch's own, or a plain word when a pane has none. */
const SESSION = '"${FY_SESSION_ID:-<your session id>}"';

/** What the ferret reads again after a compaction: the one text every harness hands its ferret. `%s` is its session id (the same argument, three times). */
export const CLAUDE_REABSORB_LINES = COMPACTION_REABSORB_LINES;

/** What the summary must keep, printed before the compaction. */
export const CLAUDE_KEEP_LINES = COMPACTION_KEEP_LINES;

const print = (lines: readonly string[], args: string): string => `printf '${lines.join('\\n')}\\n' ${args}; exit 0`;

export const CLAUDE_KEEP_COMMAND = print(CLAUDE_KEEP_LINES, '');

/** How long the hook waits for `fy agenda all` before it stops it: the command ends itself at 2.5 s, this is the net for a start that hangs. */
const PAGE_WAIT_SECONDS = 4;

/**
 * The text after a compaction when Ferretry can print the ferret's topics and items: it asks `fy agenda all`, and prints
 * the re-read lines around the page. A page that is empty, an `fy` that fails or does not answer in
 * {@link PAGE_WAIT_SECONDS} prints today's sentence instead ({@link compactionReabsorbTemplate}). The hook always exits 0, so it
 * never blocks the ferret, and what it prints is plain text (the page's own control characters are already replaced).
 */
const reabsorbCommand = (extras?: CompactionExtras): string => {
  const { before, after } = compactionPageTemplate(extras);
  const args = (count: number): string => Array.from({ length: count }, () => SESSION).join(' ');
  const count = (lines: readonly string[]): number => lines.join('\n').split('%s').length - 1;
  return [
    // No `timeout` program is needed (a Mac has none): the command runs in the background and a second background job stops it.
    `page=""; out="$(mktemp 2>/dev/null)"; if [ -n "$out" ]; then fy agenda all >"$out" 2>/dev/null & job=$!; ( trap 'kill $nap; exit' TERM; sleep ${PAGE_WAIT_SECONDS} & nap=$!; wait $nap && kill $job ) >/dev/null 2>&1 & dog=$!; if wait $job; then page="$(cat "$out")"; fi; kill $dog >/dev/null 2>&1; rm -f "$out"; fi`,
    `if [ -n "$page" ]; then printf '${before.join('\\n')}\\n' ${args(count(before))}; printf '%s\\n' "$page"; printf '${after.join('\\n')}\\n' ${args(count(after))}; exit 0; fi`,
    print(compactionReabsorbTemplate(extras), args(3)),
  ].join('; ');
};

/** The re-read hook with nothing added: the page when `fy agenda all` answers, today's sentence when it does not. */
export const CLAUDE_REABSORB_COMMAND = reabsorbCommand();

/**
 * The two hooks for ONE launch: with a plugin's `extras` (Board's task lines while Board is on) the payloads carry them,
 * without any they name core's verbs only. The hooks are the same two commands either way, so only their text differs.
 */
export const claudeCompactionHooks = (extras?: CompactionExtras) => ({
  PreCompact: [{ hooks: [{ type: 'command', command: print(compactionKeepLines(extras), '') }] }],
  SessionStart: [
    {
      matcher: CLAUDE_COMPACT_MATCHER,
      hooks: [
        {
          type: 'command',
          command: reabsorbCommand(extras),
        },
      ],
    },
  ],
});

/** The hooks with nothing added: what a launch gets while every plugin that adds to them is off. */
export const CLAUDE_COMPACTION_HOOKS = claudeCompactionHooks();
