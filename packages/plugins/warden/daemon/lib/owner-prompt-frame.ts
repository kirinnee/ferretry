/**
 * Whether a pane is exactly Claude's Bash permission prompt for one command, as RECORDED (tests/fixtures/permission-prompts of
 * the Terminals plugin: `claude-2.1.220-bash.txt`, `claude-2.1.281-bash.txt`). It reads the raw lines, so the command is matched
 * byte for byte apart from the description under it, and no whitespace is folded inside it. Pure: no IO, no clock.
 *
 *     Bash command
 *     [Tip: ...]                     (2.1.281)
 *
 *        <command>
 *        [<description>]
 *
 *     This command requires approval
 *
 *     Do you want to proceed? [(auto-refuse in ...)]
 *     ❯ 1. Yes
 *       2. Yes, and don’t ask again for: <a prefix of the command>
 *       [3. Yes, and switch to auto mode · auto mode handles these prompts for you]
 *       N. No
 *
 *     Esc to cancel · Tab to amend [· ctrl+e to explain]
 */
const TITLE = ' Bash command';
/** The one tip a recorded frame draws under the title (claude-2.1.281-bash.txt): no other text is chrome. */
const TIP = ' Tip: auto mode handles these prompts for you — choose "switch to auto mode" below';
const APPROVAL = ' This command requires approval';
const QUESTION = /^ Do you want to proceed\?(?: \(auto-refuse in [^)]*\))?$/u;
const ALWAYS = '   2. Yes, and don’t ask again for: ';
const AUTO = '3. Yes, and switch to auto mode · auto mode handles these prompts for you';
const FOOTERS: readonly string[] = [
  ' Esc to cancel · Tab to amend',
  ' Esc to cancel · Tab to amend · ctrl+e to explain',
];

const blank = (line: string | undefined): boolean => line !== undefined && line.trim() === '';

export function isRecordedBashPrompt(visible: string, command: string, description: string | undefined): boolean {
  if (command === '') return false;
  const lines = visible.split('\n').map(line => line.replace(/\r$/u, ''));
  const question = lines.findLastIndex(line => QUESTION.test(line.trimEnd()));
  const title = lines.findLastIndex((line, index) => index < question && line.trimEnd() === TITLE);
  if (question < 0 || title < 0) return false;
  // Title, an optional tip, a blank line, the body, a blank line, the approval line, a blank line, the question.
  let at = title + 1;
  if (lines[at]?.trimEnd() === TIP) at += 1;
  if (!blank(lines[at])) return false;
  at += 1;
  const approval = lines.findIndex((line, index) => index >= at && line.trimEnd() === APPROVAL);
  if (approval < 0 || approval >= question || !blank(lines[approval - 1]) || !blank(lines[approval + 1])) return false;
  if (approval + 2 !== question) return false;
  const body = lines.slice(at, approval - 1);
  if (body.some(line => !line.startsWith('   '))) return false;
  const [first, second, ...rest] = body.map(line => line.slice(3));
  if (first !== command || rest.length > 0) return false;
  if (description === undefined ? second !== undefined : second !== description) return false;
  const rows = lines.slice(question + 1);
  const [yes, always, third, fourth, ...after] = rows;
  if (yes?.trimEnd() !== ' ❯ 1. Yes' || always === undefined) return false;
  const prefix = always.startsWith(ALWAYS) ? always.slice(ALWAYS.length) : undefined;
  if (prefix === undefined || prefix === '' || !command.startsWith(prefix)) return false;
  const withAuto = third?.trim() === AUTO;
  const no = withAuto ? fourth : third;
  const rest2 = withAuto ? after : [fourth, ...after];
  if (no?.trim() !== `${withAuto ? 4 : 3}. No`) return false;
  const footer = rest2.findIndex(line => !blank(line));
  const tail = footer < 0 ? [] : rest2.slice(footer);
  return tail.length >= 1 && FOOTERS.includes(tail[0]!.trimEnd()) && tail.slice(1).every(blank);
}
