/**
 * Answering the modal dialogs a harness parks on before it will take any work.
 *
 * A launched agent does not always come up at a prompt. Claude Code asks whether you trust the
 * folder, confirms a custom API key, and gates the resume of a large session behind a menu; Codex
 * asks the trust question its own way and shows a theme picker on a fresh install. Every one of
 * these is deterministic and every one of them wedges the launch forever, because none of them is
 * ever `promptReady` — the daemon simply burned its readiness budget and reported that the agent had
 * been given no work.
 *
 * The rule this file follows is the same one picker cleanup follows: keys are returned ONLY for a
 * dialog whose affirmative path is READ OFF THE PANE. Nothing here guesses a key count, and a
 * recognised dialog whose options cannot be parsed returns nothing rather than a blind Enter.
 */
import { byRecordedHarness, recordedFamilyOfKey } from '@ferretry/core-ferrets/contract';
import { parseHarnessDialog } from './harness-dialog.ts';

/** A dialog whose affirmative path is known, and the exact keys that take it. */
export interface StartupDialogAction {
  readonly kind:
    | 'claude-trust'
    | 'codex-trust'
    | 'permission-bypass'
    | 'api-key'
    | 'onboarding'
    | 'resume-menu'
    | 'auto-default-nudge'
    | 'dev-channels'
    | 'model-switch'
    | 'effort-switch'
    | 'codex-update';
  readonly keys: readonly string[];
  /**
   * Whole screen rows the write that sends `keys` must still find IN the write itself (`WriteGuard.onScreenRows`), for an
   * answer that depends on a row's exact text (which model a confirm names), not just on a dialog being up.
   */
  readonly rows?: readonly string[];
}

export interface StartupDialogOptions {
  /**
   * How to answer Claude Code's large-session resume gate ("Resume from summary (recommended) /
   * Resume full session as-is / Don't ask me again").
   *
   * `full` keeps the session's fidelity and is the default; `summary` saves quota. Option 3 is NEVER
   * selected — it mutates global account state, so a daemon choosing it would silently change how
   * every future session on that account resumes.
   */
  readonly resumeMenuChoice?: 'full' | 'summary';
  /**
   * The REGISTERED key of the harness whose pane this is. When given, a key the family table has no row for (a third
   * harness, the family word `claude`, an empty string for a pane no launch identified) is answered NOTHING: no
   * family's legacy update/trust/resume answer is pressed on a guess read off the screen, and the caller waits and
   * says why. Absent: the caller has no identity to gate on (a pure read of a frame).
   */
  readonly harness?: string;
}

/** One rendered menu row: whether the cursor sits on it, and its lowercased label. */
interface MenuOption {
  readonly selected: boolean;
  readonly label: string;
}

/** `❯ 1. Resume from summary (recommended)` — the cursor mark, the number, the label. */
const NUMBERED_ROW = /^\s*([>›❯»])?\s*(\d+)[.)]\s+(.+)$/u;

function menuOptions(pane: string): readonly MenuOption[] {
  return pane.split('\n').flatMap(line => {
    const match = NUMBERED_ROW.exec(line);
    return match === null ? [] : [{ selected: match[1] !== undefined, label: match[3]!.trim().toLowerCase() }];
  });
}

/**
 * The arrow keys that move the cursor from where it is to the row we want, then Enter.
 *
 * Both indices must be known. A wanted row with no visible cursor is the case that matters: pressing
 * Enter there submits whatever the harness has highlighted, which is exactly the guess this refuses
 * to make — the one exception is a wanted row that is already first, where the harness's own default
 * highlight is the row we want anyway.
 */
function keysTo(options: readonly MenuOption[], wanted: number): readonly string[] {
  if (wanted < 0) return [];
  const selected = options.findIndex(option => option.selected);
  if (selected < 0) return wanted === 0 ? ['Enter'] : [];
  const direction = wanted > selected ? 'Down' : 'Up';
  return [...Array.from({ length: Math.abs(wanted - selected) }, () => direction), 'Enter'];
}

/**
 * Claude Code's large-session resume gate.
 *
 * It appears on every resume of a big session and stays until answered, so a daemon that cannot
 * answer it cannot revive a long-running agent at all.
 */
export function resumeMenuAction(pane: string, choice: 'full' | 'summary'): StartupDialogAction | undefined {
  const lower = pane.toLowerCase();
  if (!lower.includes('resume from summary') || !lower.includes('resume full session')) return undefined;
  const options = menuOptions(pane);
  const keys = keysTo(
    options,
    options.findIndex(option =>
      choice === 'summary' ? option.label.startsWith('resume from summary') : option.label.startsWith('resume full'),
    ),
  );
  return keys.length === 0 ? undefined : { kind: 'resume-menu', keys };
}

/** The exact title of the warning; matched as a whole trimmed line, never as a phrase inside prose. */
const DEV_CHANNELS_TITLE = 'WARNING: Loading development channels';
/**
 * The body of the 2.1.317 warning, as one line of single-spaced words: its measured paragraphs in order. The pane wraps it
 * to its own width, so the lines under the title are compared joined, never one by one.
 */
const DEV_CHANNELS_BODY =
  '--dangerously-load-development-channels is for local channel development only. Do not use this option to run ' +
  'channels you have downloaded off the internet. Please use --channels to run a list of approved channels. ' +
  'Channels: server:ferretry';
const DEV_CHANNELS_OPTIONS = ['I am using this for local development', 'Exit'] as const;
/**
 * What tmux itself must still find on the screen in the write that answers the confirm (`WriteGuard.onScreen`): the
 * title, and the FIRST row with the selection marker on it. `devChannelsAction` judged the whole dialog from a captured
 * frame; the write re-proves its two decisive facts, so a redraw that replaced the dialog or moved the selection
 * between that frame and the key is answered with nothing.
 */
export const DEV_CHANNELS_ON_SCREEN: readonly string[] = [DEV_CHANNELS_TITLE, `❯ 1. ${DEV_CHANNELS_OPTIONS[0]}`];
/**
 * The hint under the options. Claude Code 2.1.317 draws it `Enter to confirm · Esc to cancel`, 2.1.353 (measured on a real
 * pane) `enter to confirm · esc to cancel`: the words are the same, so the case is not part of the proof.
 */
const DEV_CHANNELS_FOOTER = /^Enter to confirm\s*[·•|-]\s*Esc to cancel$/iu;
/** A line that is only a box edge: drawing characters and spaces. */
const BOX_EDGE = /^[\s─━│┃┌┐└┘├┤┬┴┼╭╮╰╯═║╔╗╚╝|+-]*$/u;
/** A content line inside a box: its edge characters come off. */
const BOX_SIDES = /^[\s│┃║|]+|[\s│┃║|]+$/gu;

/**
 * Claude Code's "WARNING: Loading development channels" screen, which every launch with
 * `--dangerously-load-development-channels` shows (the fixed layer's flag for Ferretry's own channel):
 * `❯ 1. I am using this for local development` over `2. Exit`. Answered with the FIRST row only, and ONLY when this
 * dialog IS the bottom of the screen: from the LAST title line to the last non-blank line of the pane, every line must be
 * one of the dialog's own — its known body (compared joined, the pane wraps it), the two numbered rows, its hint and box
 * edges — with the selection marker on row 1 alone. Anything else after the title (an unnumbered consent menu, a prompt,
 * another dialog, a second marker) means this is not the dialog in front of the person, whatever is quoted above it, and
 * answers nothing — a key pressed on the wrong dialog is an answer to a question nobody read. Exit is never chosen.
 */
export function devChannelsAction(pane: string): StartupDialogAction | undefined {
  const lines = pane
    .trimEnd()
    .split('\n')
    .map(line => line.replace(BOX_SIDES, ''));
  const title = lines.findLastIndex(line => line === DEV_CHANNELS_TITLE);
  if (title === -1) return undefined;
  const rest = lines.slice(title + 1).filter(line => line !== '' && !BOX_EDGE.test(line));
  const firstOption = rest.findIndex(line => NUMBERED_ROW.test(line));
  if (firstOption === -1) return undefined;
  if (rest.slice(0, firstOption).join(' ').replace(/\s+/gu, ' ') !== DEV_CHANNELS_BODY) return undefined;
  const rows = rest.slice(firstOption, firstOption + DEV_CHANNELS_OPTIONS.length);
  const options = rows.flatMap(line => {
    const match = NUMBERED_ROW.exec(line);
    return match === null
      ? []
      : [{ selected: match[1] !== undefined, number: Number(match[2]), label: (match[3] ?? '').trim() }];
  });
  const complete =
    options.length === DEV_CHANNELS_OPTIONS.length &&
    options.every((option, index) => option.number === index + 1 && option.label === DEV_CHANNELS_OPTIONS[index]);
  if (!complete || options[0]?.selected !== true || options[1]?.selected === true) return undefined;
  const after = rest.slice(firstOption + DEV_CHANNELS_OPTIONS.length);
  if (!after.every(line => DEV_CHANNELS_FOOTER.test(line))) return undefined;
  return { kind: 'dev-channels', keys: ['Enter'] };
}

const MODEL_SWITCH_LEAD = 'Your next response will be slower and use more tokens';
const MODEL_SWITCH_YES = /^Yes, switch to (\S.*)$/u;
const MODEL_SWITCH_NO = 'No, go back';
/** What the harness's own hint line says, in either case. */
const MODEL_SWITCH_FOOTER = DEV_CHANNELS_FOOTER;

/** A model as one comparable word: no `claude-` prefix, no `[1m]` selector, no case, no dots, dashes or spaces. */
function modelWord(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/\[[a-z0-9]{1,8}\]$/u, '')
    .replace(/^claude-/u, '')
    .replace(/[^a-z0-9]/gu, '');
}

/** The levels `/effort` takes: a request that IS one of these asked for an effort, any other asked for a model. */
const EFFORT_WORDS: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

/** Which of Claude Code's two confirms: they are one dialog with two titles. */
export type SwitchConfirm = 'model' | 'effort';

/** Each confirm's exact title, matched as a whole trimmed line (2.1.353, both read off a real pane). */
const SWITCH_TITLES: Readonly<Record<SwitchConfirm, string>> = {
  model: 'Switch model?',
  effort: 'Change effort level?',
};

/** The confirm a request can raise, so a level never answers the model's dialog nor a model the effort's. */
const confirmFor = (requested: string): SwitchConfirm => (EFFORT_WORDS.has(requested) ? 'effort' : 'model');

/**
 * What tmux itself must still find on screen in the write that answers the confirm `requested` raises: its title and the
 * first row, selected. The model or level is proved by `modelSwitchAction` on the frame just read; the write re-proves the
 * dialog and its selection, so a redraw that replaced it between the frame and the key is answered with nothing.
 */
// tmux's own format cannot carry a comma or a question mark in the text it searches (write-guard.ts), so the title is
// searched without its "?" and the row as far as its first word.
export const switchOnScreen = (requested: string): readonly string[] => [
  SWITCH_TITLES[confirmFor(requested)].slice(0, -1),
  '❯ 1. Yes',
];

/**
 * Claude Code's "Switch model?" and "Change effort level?" confirms (`1. Yes, switch to <model or level>` over
 * `2. No, go back`), which it draws after a `/model` or an `/effort` on a conversation whose prompt cache would be lost.
 * Answered Yes, with Enter on the highlighted row, ONLY for `requested` — the model or level a Ferretry-sent command asked
 * for — and ONLY when this dialog IS the bottom of the screen: from the title on, every line is the lead sentence and its
 * body, the two rows (selection on row 1 alone), the hint and box edges. Another model or level on screen, the other
 * confirm, a moved selection, a different second row or anything after the hint answers nothing. The caller decides there
 * WAS a Ferretry-sent switch; this function never answers a screen nobody asked for.
 */
export function modelSwitchAction(pane: string, requested: string): StartupDialogAction | undefined {
  const wanted = modelWord(requested);
  if (wanted === '') return undefined;
  const confirm = confirmFor(requested);
  const lines = pane
    .trimEnd()
    .split('\n')
    .map(line => line.replace(BOX_SIDES, ''));
  const title = lines.findLastIndex(line => line === SWITCH_TITLES[confirm]);
  if (title === -1) return undefined;
  const rest = lines.slice(title + 1).filter(line => line !== '' && !BOX_EDGE.test(line));
  const firstRow = rest.findIndex(line => NUMBERED_ROW.test(line));
  // A narrow pane wraps the lead, so the lines above the rows are compared joined.
  if (firstRow === -1 || !rest.slice(0, firstRow).join(' ').startsWith(MODEL_SWITCH_LEAD)) return undefined;
  const [yes, no] = rest.slice(firstRow, firstRow + 2).map(line => NUMBERED_ROW.exec(line));
  if (yes === null || yes === undefined || no === null || no === undefined) return undefined;
  const named = MODEL_SWITCH_YES.exec((yes[3] ?? '').trim());
  const rowsRight =
    yes[1] !== undefined &&
    yes[2] === '1' &&
    no[1] === undefined &&
    no[2] === '2' &&
    (no[3] ?? '').trim() === MODEL_SWITCH_NO;
  if (named === null || !rowsRight || modelWord(named[1] ?? '') !== wanted) return undefined;
  if (!rest.slice(firstRow + 2).every(line => MODEL_SWITCH_FOOTER.test(line))) return undefined;
  // The row exactly as read, selected: the write re-finds THIS line, so a redraw naming another model (or one whose name
  // merely extends this one) between the frame and the key answers nothing.
  return { kind: `${confirm}-switch`, keys: ['Enter'], rows: [`❯ 1. ${(yes[3] ?? '').trim()}`] };
}

/**
 * The ACTIVE confirm, read as ONE run of text: its lead sentence, then `1. Yes, switch to <model>` and `2. No, go back`,
 * then at most the hint. A narrow pane wraps the lead, a row or the hint over several lines, so the lines after the title are
 * joined with single spaces before they are matched — the same text at any width. The selection arrow before a row is
 * optional (it moves), and the match is anchored at both ends: anything drawn after the hint or the last row breaks it.
 */
const MODEL_SWITCH_ACTIVE = new RegExp(
  `^${MODEL_SWITCH_LEAD}\\b.*? (?:[>›❯»] )?1[.)] Yes, switch to \\S.*? (?:[>›❯»] )?2[.)] ${MODEL_SWITCH_NO}(?: enter to confirm [·•|-] esc to cancel)?$`,
  'iu',
);

/**
 * Which of the two confirms is the ACTIVE modal, for whatever model or level: a watch for ITS model ends on another's.
 * The title alone is not proof: a transcript line quoting it above a ready composer is just text. The confirm is up only when
 * it is the live bottom of the pane — everything after the title, wrapped or not, is its own lead, its two rows and the hint —
 * so a composer, a prompt or any other line drawn after the title means the confirm is not the thing the pane waits on.
 */
export const switchConfirmShown = (pane: string): SwitchConfirm | undefined => {
  const lines = pane
    .trimEnd()
    .split('\n')
    .map(line => line.replace(BOX_SIDES, ''));
  const title = lines.findLastIndex(line => line === SWITCH_TITLES.model || line === SWITCH_TITLES.effort);
  if (title === -1) return undefined;
  const body = lines
    .slice(title + 1)
    .filter(line => line !== '' && !BOX_EDGE.test(line))
    .join(' ')
    .replace(/\s+/gu, ' ');
  if (!MODEL_SWITCH_ACTIVE.test(body)) return undefined;
  return lines[title] === SWITCH_TITLES.effort ? 'effort' : 'model';
};

/** `❯ No, keep bypass permissions` — the auto-default nudge draws its rows with no numbers. */
const AUTO_NUDGE_ROW = /^\s*[│|]?\s*([>›❯»])?\s*(yes, set auto mode as my default permission mode|no, keep \S.*)$/iu;

/**
 * Claude Code's one-shot "Make auto mode your default permission mode?" dialog, answered NO.
 *
 * No is the answer that changes nothing: the session keeps the permission mode its owner chose, and
 * Claude only records that the dialog was seen. Yes would rewrite the account's own default — a
 * choice no daemon gets to make. The fixed layer stops the dialog appearing at all; this is for a
 * runtime that has not been re-applied since, or a harness that brings it back another way.
 */
function autoDefaultNudgeAction(pane: string): StartupDialogAction | undefined {
  if (!pane.toLowerCase().includes('make auto mode your default permission mode?')) return undefined;
  const options = pane.split('\n').flatMap(line => {
    const match = AUTO_NUDGE_ROW.exec(line);
    return match === null ? [] : [{ selected: match[1] !== undefined, label: match[2]!.trim().toLowerCase() }];
  });
  const keys = keysTo(
    options,
    options.findIndex(option => option.label.startsWith('no, keep')),
  );
  return keys.length === 0 ? undefined : { kind: 'auto-default-nudge', keys };
}

/**
 * Codex's "Update available" prompt, answered SKIP.
 *
 * Skip installs nothing and records nothing — measured on 0.145.0 and 0.156.1: `version.json` keeps
 * `dismissed_version` empty, so the next launch asks again and a person at the terminal still sees it.
 * "Update now" would run a package manager on the owner's machine and "Skip until next version" would
 * write their choice, so neither is ever picked. Arrows, then Enter: the update prompt acts on a digit
 * the moment it is pressed, but its rows are read off the pane like every other dialog's.
 */
export function codexUpdateAction(pane: string): StartupDialogAction | undefined {
  const dialog = parseHarnessDialog(pane);
  if (dialog?.kind !== 'update' || dialog.selected === undefined) return undefined;
  // Only Codex's update prompt is answered here: Claude's is never skipped on a guess.
  if (!byRecordedHarness(dialog.harness, { claude: () => false, codex: () => true })) return undefined;
  const skip = dialog.options.find(option => option.label.toLowerCase() === 'skip');
  if (skip === undefined) return undefined;
  const distance = skip.number - dialog.selected;
  const move = distance > 0 ? 'Down' : 'Up';
  return { kind: 'codex-update', keys: [...Array.from({ length: Math.abs(distance) }, () => move), 'Enter'] };
}

/**
 * Codex's note on a trust screen raised in a subdirectory of a Git repository (0.145.0 and 0.163.0
 * alike): saying yes there trusts the whole repository, not the launch folder the fixed layer trusts.
 */
const CODEX_TRUSTS_REPOSITORY_ROOT = 'trusting will apply to the repository root';

/** Which of the recognised trust/confirmation dialogs the frame is showing, if any. */
function dialogKind(lower: string): StartupDialogAction['kind'] | undefined {
  if (lower.includes('do you trust the contents of this directory') || lower.includes('trust this folder? codex can'))
    // A yes that would trust more than the launch folder is a new decision, so a person makes it.
    return lower.includes(CODEX_TRUSTS_REPOSITORY_ROOT) ? undefined : 'codex-trust';
  if (
    (lower.includes('quick safety check') && lower.includes('yes, i trust this folder')) ||
    lower.includes('do you trust the files')
  )
    return 'claude-trust';
  if (lower.includes('yes, i accept') && lower.includes('no, exit')) return 'permission-bypass';
  // Claude Code's "Detected a custom API key" confirmation defaults to No, and the daemon's wrappers
  // export that key deliberately — refusing it would launch the agent against the wrong account.
  if (lower.includes('do you want to use this api key')) return 'api-key';
  return undefined;
}

/** The theme picker's heading, as a row of its own: `Choose the text style that looks best…` or `Select theme`. */
const THEME_HEADING = /^\s*[│|]?\s*(?:choose the text style\b|select theme\b)/iu;

/** Claude's composer drawn below a heading: a flush rule with its flush `❯` / `>` prompt row directly under it. */
const COMPOSER_RULE = /^[─━]{3,}/u;
const COMPOSER_PROMPT = /^[❯>](?:\s.*)?$/u;
/** Codex's prompt row, its `›` in the first column: its composer, or a message of the person's in its transcript. */
const CODEX_PROMPT_ROW = /^›(?:\s.*)?$/u;

/**
 * Whether the frame is Claude Code's first-run theme picker: its heading starts a row, a numbered row the cursor sits on
 * is drawn below it, and no composer of either harness is drawn below it (the picker replaces the composer, and it never
 * draws Codex's flush `›`). The words alone are not enough: a transcript line or a question that quotes them is not the
 * picker, and an Enter there would submit or answer something else — on Codex an earlier `› 1. …` message of the
 * person's under a quoted heading is shaped like the picker's cursor row. The ONE reading of the picker: the startup
 * action presses Enter on it and the blocking-prompt reader (`paneBlockingPrompt`) names it, so a quote above an idle
 * prompt is neither answered nor waited on.
 *
 * `harness` is the REGISTERED key of the pane's harness where the caller knows it: only Claude Code draws this picker, so
 * on any other harness's pane it is never shown. Absent, the structure alone decides.
 */
export function themePickerShown(pane: string, harness?: string): boolean {
  if (harness !== undefined && recordedFamilyOfKey(harness) !== 'claude') return false;
  const rows = pane.replaceAll('\r\n', '\n').split('\n');
  const heading = rows.findLastIndex(row => THEME_HEADING.test(row));
  if (heading < 0) return false;
  const below = rows.slice(heading + 1);
  if (below.some((row, at) => COMPOSER_RULE.test(row) && COMPOSER_PROMPT.test(below[at + 1] ?? ''))) return false;
  if (below.some(row => CODEX_PROMPT_ROW.test(row))) return false;
  return menuOptions(below.join('\n')).some(option => option.selected);
}

/** `❯ No, exit` / `  Yes, I trust this folder` — a yes/no row drawn with no number, the cursor mark optional. */
const YES_NO_ROW = /^\s*[│|]?\s*([>›❯»])?\s*((?:yes|no)\b.{0,79})$/iu;

/**
 * The rows of a dialog that draws them without numbers.
 *
 * Claude Code 2.1.281 draws its folder-trust screen as `❯ No, exit` over `  Yes, I trust this folder` —
 * the cancel row FIRST and selected — and its custom-API-key confirmation as `  Yes` over `❯ No
 * (recommended)`. With only numbered rows read, neither had any, so the dialog was recognised, no keys
 * were found, and `❯ No, exit` plus an indented `Yes…` row were read as a person's half-typed draft.
 */
function yesNoOptions(pane: string): readonly MenuOption[] {
  return pane.split('\n').flatMap(line => {
    const match = YES_NO_ROW.exec(line);
    return match === null
      ? []
      : [{ selected: match[1] !== undefined, label: (match[2] as string).trim().toLowerCase() }];
  });
}

/** The row a trust-style dialog wants: the first option that says yes. */
function affirmativeRow(options: readonly MenuOption[]): number {
  return options.findIndex(option => /\b(yes|accept|continue|trust)\b/.test(option.label));
}

/**
 * The keystrokes that clear the startup dialog on this frame, or nothing when the frame shows no
 * dialog this function knows how to answer.
 *
 * The resume menu is checked first because it is the only one whose answer is a CHOICE rather than a
 * yes: its rows also contain the word "resume", not "yes", so the affirmative search below would
 * find nothing and the pane would sit there.
 */
export function startupDialogAction(pane: string, options: StartupDialogOptions = {}): StartupDialogAction | undefined {
  // A harness the family table has no row for gets none of the legacy family answers: the screen never picks one.
  if (options.harness !== undefined && recordedFamilyOfKey(options.harness) === undefined) return undefined;
  const resumeMenu = resumeMenuAction(pane, options.resumeMenuChoice ?? 'full');
  if (resumeMenu !== undefined) return resumeMenu;
  // Its rows carry no numbers, so it has its own row parser rather than the affirmative search below.
  const nudge = autoDefaultNudgeAction(pane);
  if (nudge !== undefined) return nudge;
  const update = codexUpdateAction(pane);
  if (update !== undefined) return update;
  const channels = devChannelsAction(pane);
  if (channels !== undefined) return channels;
  const lower = pane.toLowerCase();
  // The theme picker has no wrong answer: every row is a text style, and the harness proceeds on any
  // of them. It is the one dialog that needs no row search.
  if (themePickerShown(pane, options.harness)) return { kind: 'onboarding', keys: ['Enter'] };
  const kind = dialogKind(lower);
  if (kind === undefined) return undefined;
  const numbered = menuOptions(pane);
  const rows = numbered.length > 0 || (kind !== 'claude-trust' && kind !== 'api-key') ? numbered : yesNoOptions(pane);
  const keys = keysTo(rows, affirmativeRow(rows));
  return keys.length === 0 ? undefined : { kind, keys };
}
