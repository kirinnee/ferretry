/**
 * THE `Stop` REPORT: `turn-done`, and ONE word more, whether work goes on INSIDE Claude after the turn.
 *
 * Claude hands its `Stop` hook a JSON object on stdin that carries `background_tasks` (shells and agents still running) and
 * `session_crons` (timers). A helper with one of them LOOKS finished (an idle prompt, a turn over) and is not, so the report
 * carries `"background":"none"` (both lists were there and empty) or `"background":"some"` (either held an entry). When either
 * list is missing from the payload nothing more is said: the daemon reads that as unknown and never asks the helper anything.
 * Never a command, a description or a prompt text leaves: only the one word.
 *
 * The lists are looked for as the UNESCAPED `"background_tasks":[` and `"session_crons":[` anywhere in the whole stream. Inside
 * a JSON string every quote is escaped, so a prompt or a last message that contains that very text cannot say it: the escaped
 * form has a backslash before the closing quote of the key and never matches.
 *
 * Every promise of `signal-hook.ts` stays: the hook exits 0 at once on every path (the read is a background job on a copy of
 * the descriptor, drained to the end whatever else happens), the credential reaches `curl` on its standard input and never a
 * command line, `curl --disable` is the first word of the call, a stdin that is closed or a terminal is replaced by an empty
 * one, and a background job of Claude (`CLAUDE_JOB_DIR`) sends nothing at all.
 */

/** The two `curl` configs the command prints: the plain `turn-done` report and the one that also carries the word. */
export interface TurnDoneConfigs {
  /** `%s` home, `%s` credential, `%s` kind (`turn-done`). */
  readonly plain: string;
  /** `%s` home, `%s` credential, `%s` the word `none` or `some`. */
  readonly withBackground: string;
}

/** The two keys' first appearance, and whether each list was empty (`]` right after `[`, spaces allowed). */
const LISTS = `LC_ALL=C grep -o -E '"(background_tasks|session_crons)": *\\[ *.?'`;
const VERDICT = `LC_ALL=C awk '/^"background_tasks"/ { if (!a) { a = 1; if ($0 ~ /\\]$/) ea = 1 } } /^"session_crons"/ { if (!b) { b = 1; if ($0 ~ /\\]$/) eb = 1 } } END { if (a && b) print (ea && eb) ? "none" : "some" }'`;

export const turnDoneCommand = (configs: TurnDoneConfigs): string =>
  [
    'exec >/dev/null 2>&1',
    // A closed or terminal stdin has nothing to read: an empty one stands in, so the job below always has a stream to end.
    '( : <&0 ) && [ ! -t 0 ] || exec 0</dev/null',
    'exec 3<&0',
    '{',
    '  token="${FY_SESSION_TOKEN:-}"; home="${FY_HOME:-}"',
    // The whole stream is read on EVERY path (a report, no report, a background job): the harness's write never meets a closed pipe.
    `  word=$(${LISTS} | ${VERDICT})`,
    '  if [ -z "${CLAUDE_JOB_DIR:-}" ] && [ -n "$token" ] && [ -n "$home" ] && command -v curl >/dev/null 2>&1; then',
    '    if [ -n "$word" ]; then',
    `      printf '${configs.withBackground}\\n' "$home" "$token" "$word" | curl --disable -K - ;`,
    '    else',
    `      printf '${configs.plain}\\n' "$home" "$token" 'turn-done' | curl --disable -K - ;`,
    '    fi',
    '  fi',
    '} <&3 3<&- &',
    'exit 0',
  ].join('\n');
