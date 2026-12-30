/**
 * Driving Codex's native picker to an EXACT model and reasoning level.
 *
 * Codex offers no command that takes a model as an argument, so the only way to change the model of
 * a live session is to send keystrokes into its own modal. That makes this the most dangerous write
 * in the daemon, and every rule below exists because the alternative selects the wrong thing:
 *
 *   * NO COUNTED ARROWS, NO ASSUMED ORDERING. A key is a digit derived from a row that was positively
 *     read off a positively identified screen. A row no digit reaches (past the ninth, or below the
 *     part of the list Codex draws) is walked to with the arrow, ONE step at a time: the cursor's row
 *     is read again after every step, and Enter goes only while the cursor stands on the exact name.
 *   * THE SCREEN IS RE-READ BEFORE EVERY KEY. The transport is handed the exact row it is addressing
 *     and checks the pane still shows it; the picker is asynchronous, and a digit typed into a
 *     screen that has since changed picks whatever now sits in that position.
 *   * THE QUICK PICKER IS REFUSED WHEN IT CANNOT EXPRESS THE TARGET. Choosing a quick row applies
 *     that model's preset level directly whenever the row has no advanced level to reach, so a
 *     request for a different level would be silently lost. Preflight reads the real screen and
 *     refuses before a single digit is sent — but ONLY for a row that is actually visible in the
 *     quick list, because the same model reached through `All models` shows the normal level screen.
 *
 * BOUNDED BY OBSERVATIONS, NOT BY A DEADLINE, for the reason picker cleanup is: a wall clock makes
 * the number of keys sent into a live pane depend on how loaded the host is, and turns "Codex never
 * opened its picker" and "the box was busy for four seconds" into the same failure. Frames showing Codex's
 * startup park (`Waiting for startup`) are not charged to that budget: they have their own per-await ceiling
 * (`CODEX_STARTUP_WAIT_OBSERVATIONS`), intentionally per await, because each stage can only be parked once
 * Codex is still starting, and the ceiling only has to outlast Codex's own startup timeout.
 */

import { type InjectionOutcome, paneShowsStartupWait } from './pane-screen.ts';
import {
  type CodexCursorRow,
  type CodexPickerRow,
  type CodexPickerScreen,
  parseCodexPickerScreen,
  pickerRowFor,
} from './picker-screen.ts';
import { ADVANCED_EFFORTS, type CodexPickerTarget } from './runtime-switch.ts';

/** One frame of the pane the picker is on. */
export interface CodexPickerFrame {
  readonly alive: boolean;
  readonly dead: boolean;
  readonly promptReady: boolean;
  readonly visible: string;
}

/** The exact row a queued keystroke is aimed at, re-verified by the transport before it is sent. */
export interface CodexPickerKeyExpectation {
  readonly kind: CodexPickerScreen['kind'];
  readonly title?: string;
  readonly row: CodexPickerRow;
}

/** The row the cursor must still stand on when an arrow or Enter is sent. */
export interface CodexCursorKeyExpectation {
  readonly kind: CodexPickerScreen['kind'];
  readonly title?: string;
  readonly row: CodexCursorRow;
}

/** The IO seam the driver needs, so the decisions above never learn what a terminal is. */
export interface CodexPickerDrivePort {
  /** Type the picker-opening command. `turn-started` means Codex read it as a message instead. */
  openPicker(): Promise<InjectionOutcome>;
  readPane(): Promise<CodexPickerFrame>;
  /** Send one digit to the exact pane, refusing if the pane no longer shows `expected`. */
  sendKey(key: string, expected: CodexPickerKeyExpectation): Promise<void>;
  /**
   * Press one key of the cursor, refusing if the cursor no longer stands on `expected.row`. Absent: a pane with no such
   * keys, where a row no digit reaches is refused.
   */
  sendCursorKey?(key: 'Down' | 'Enter', expected: CodexCursorKeyExpectation): Promise<void>;
}

/** Redraw allowance between observations, and the ceiling on how many are taken. */
export interface PickerDrivePolicy {
  readonly settleMs: number;
  readonly maxObservations: number;
  /**
   * The ceiling on frames in which Codex says it is still STARTING (`paneShowsStartupWait`), which are
   * not charged to `maxObservations`. Defaults to {@link CODEX_STARTUP_WAIT_OBSERVATIONS}.
   */
  readonly maxStartupWaitObservations?: number;
}

/** The most steps taken down one list. Far above any list Codex has; a list that comes round to its start ends the walk first. */
const MAX_CURSOR_STEPS = 60;

const defaultPickerDrivePolicy: PickerDrivePolicy = { settleMs: 50, maxObservations: 80 };

/**
 * How many frames of "Codex is still starting" a drive sits through before it counts them.
 *
 * NOT a larger picker budget. `maxObservations` measures how long a picker takes to draw once Codex
 * can draw it, and that stays bounded by observations for the reason given above. A `/model` typed
 * while Codex 0.166 is still starting is parked behind `Waiting for startup` until an `account/read`
 * round trip to chatgpt.com returns, and that wait is the NETWORK's: the host being idle does not
 * shorten it, so charging it to the picker budget failed drives on a slow link ("did not open its model
 * list"). Codex bounds that wait itself — it exits with "workspace routing discovery timed out" about
 * fifteen seconds in (measured on 0.166.0), which ends the drive as an exit — so this ceiling only has
 * to outlast that: 400 frames at the default 50 ms settle is at least twenty seconds, and a loaded host
 * only makes each frame slower, never the ceiling shorter.
 */
const CODEX_STARTUP_WAIT_OBSERVATIONS = 400;

/** Sleeping is a capability, not a decision. */
export interface PickerSleeper {
  sleep(milliseconds: number): Promise<void>;
}

/** A picker drive that did not reach its target. Always paired with cleanup by the caller. */
export class CodexPickerDriveError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CodexPickerDriveError';
  }
}

/** How a drive that stopped is told to a person: no key chose a setting yet, or one did and nobody saw how it ended. */
const NOTHING_CHANGED = ', so nothing was changed. Try again, or type /model in its terminal.';
const LOOK_FIRST = '. Look at the model in its terminal before you try again.';

/**
 * The row label Codex renders for a reasoning level.
 *
 * A table rather than a capitalisation rule: `xhigh` renders as `Extra high`, and a rule that got
 * that one wrong would send a digit for a row that is not the one it names. An unknown level falls
 * through unchanged so a level this table has not learned still gets an exact-match attempt rather
 * than a mangled one.
 */
const EFFORT_LABELS: Readonly<Record<string, string>> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
};

export function codexEffortLabel(effort: string): string {
  return EFFORT_LABELS[effort] ?? effort;
}

/** The `All models` row, and the submenu row that reaches the advanced levels. */
const ALL_MODELS_ROW = 'All models';
const MORE_REASONING_ROW = 'More reasoning…';
/** Codex asks which scopes a level change applies to when the session is in Plan mode. */
const PLAN_SCOPE_ROW = 'Apply to global default and Plan mode override';

/**
 * One name, however it is cased and whether its words are joined by a space or a hyphen. Codex title-cases a name its
 * catalog need not, and one Codex (0.180.0) says `GPT-5.6-Luna` in its catalog and draws `GPT-5.6 Luna` in its list. Nothing
 * else is forgiven: every letter, digit and dot still has to be the same.
 */
const nameKey = (name: string): string =>
  name
    .trim()
    .toLocaleLowerCase()
    .replace(/[\s-]+/gu, '-');
const sameName = (name: string, wanted: string): boolean => nameKey(name) === nameKey(wanted);

function rowNamed(screen: CodexPickerScreen, name: string): CodexPickerRow | undefined {
  const exact = pickerRowFor(screen, name);
  if (exact !== undefined) return exact;
  const alike = screen.rows.filter(row => sameName(row.name, name));
  // Two rows with one name are a list nobody can choose from safely.
  return alike.length === 1 ? alike[0] : undefined;
}

/**
 * The row that is this target's model. Codex renders a model under its display name, which for a
 * catalog's model is not its id ("DeepSeek V4 Pro" for `deepseek-v4-pro`), so the name the account
 * advertised is tried first and the id second; both are the model's own names, never a guess.
 */
function modelRow(screen: CodexPickerScreen, target: CodexPickerTarget): CodexPickerRow | undefined {
  return (
    (target.rowName === undefined ? undefined : rowNamed(screen, target.rowName)) ?? rowNamed(screen, target.model)
  );
}

/**
 * Why the visible quick picker cannot express this target, if it cannot.
 *
 * Only a target that is a VISIBLE quick row is judged here. A model absent from the quick list is
 * reached through `All models`, whose flow shows the ordinary level screen, so it stays eligible.
 *
 * THE VERDICT COMES FROM THE PLANNER'S FLAG, NOT FROM THE PRESET'S NAME. Judging by the name read an
 * account that advertises levels and no default as "no mismatch" — the very case the planner marks
 * for preflight — so the row was selected, Codex applied whatever preset it liked, the picker
 * returned to a prompt, and the daemon reported the level the caller asked for on a session that was
 * not running it. An unknown preset is refused for the same reason a differing one is: neither can
 * be shown to be the requested effort.
 */
export function quickPickerRefusal(screen: CodexPickerScreen, target: CodexPickerTarget): string | undefined {
  if (screen.kind !== 'quick-models' || modelRow(screen, target) === undefined) return undefined;
  if (target.quickPickerAppliesPreset !== true) return undefined;
  const preset =
    target.quickPickerDefaultEffort === undefined
      ? 'a reasoning level this account does not advertise'
      : `its default ${target.quickPickerDefaultEffort} reasoning level`;
  return `Codex quick picker can only apply ${preset} for ${target.model}, not ${target.effort}`;
}

export class CodexModelPickerDriver {
  constructor(
    private readonly transport: CodexPickerDrivePort,
    private readonly sleeper: PickerSleeper,
    private readonly policy: PickerDrivePolicy = defaultPickerDrivePolicy,
  ) {}

  /**
   * Open the picker and read it WITHOUT selecting anything.
   *
   * Its answer is the screen {@link drive} then starts from, so the target is judged against the
   * pane that was actually rendered rather than against the catalog's description of it.
   */
  async preflight(target: CodexPickerTarget): Promise<CodexPickerScreen> {
    const opened = await this.transport.openPicker();
    if (opened !== 'handled-local')
      throw new CodexPickerDriveError(`Codex took /model for a message instead of opening its model list${LOOK_FIRST}`);
    // THE LIST DECIDES, not a prompt read elsewhere on the screen. The screen's own reading already refuses a title with a
    // composer under it (scrollback); asking for "no prompt" besides made an open list invisible for as long as it stood
    // open, whenever the reader of prompts did not know one line of it (Codex 0.170 draws `↓` under a list that scrolls).
    const screen = await this.#await(
      candidate => (candidate.kind === 'quick-models' || candidate.kind === 'all-models') && candidate.rows.length > 0,
      'open its model list',
      NOTHING_CHANGED,
    );
    this.#assertExpressible(screen, target);
    return screen;
  }

  /**
   * Reach the target, or throw with the stage that was not reached.
   *
   * IT ALWAYS PREFLIGHTS, and takes no screen from its caller. The composition root used to decide
   * whether to preflight from a `needsPreflight` flag on the plan and pass the screen back in — but
   * both arms of that choice ended up here, and this method preflighted itself whenever the caller
   * did not, so the flag selected between two identical behaviours while reading like a safety
   * switch. Worse, the parameter was a bypass: a caller could hand in any screen, which is why this
   * body needed a second expressibility assertion to defend an invariant preflight had already
   * established. Removing the parameter removes both the false choice and the bypass, and the
   * guarantee — the target is judged against a screen this driver positively read — becomes
   * structural instead of conventional.
   *
   * Success means the picker positively returned to a parsed idle prompt. It does NOT mean Codex has
   * applied the setting: that is proved by the session's own observed runtime, which the caller
   * reads afterwards, and claiming it here would be the daemon asserting an outcome it did not see.
   */
  async drive(target: CodexPickerTarget): Promise<void> {
    let screen = await this.preflight(target);

    if (screen.kind === 'quick-models' && modelRow(screen, target) === undefined) {
      await this.#choose(screen, ALL_MODELS_ROW, 'the quick model list');
      screen = await this.#await(
        candidate => candidate.kind === 'all-models',
        'open its full model list',
        NOTHING_CHANGED,
      );
    }
    await this.#chooseModel(screen, target);

    const levels = `reasoning choices for ${target.model}`;
    let next = await this.#await(
      (candidate, frame) =>
        candidate.kind === 'reasoning' ||
        candidate.kind === 'plan-scope' ||
        (candidate.kind === 'none' && frame.promptReady),
      `show the reasoning levels of ${target.model}`,
      LOOK_FIRST,
    );
    if (next.kind === 'reasoning') {
      if (target.effort === undefined)
        throw new CodexPickerDriveError(`Codex asked for a reasoning level for ${target.model}, which was not named`);
      if (ADVANCED_EFFORTS.includes(target.effort)) {
        await this.#choose(next, MORE_REASONING_ROW, levels);
        next = await this.#await(
          candidate => candidate.kind === 'advanced-reasoning',
          `show the higher reasoning levels of ${target.model}`,
          NOTHING_CHANGED,
        );
      }
      await this.#choose(next, codexEffortLabel(target.effort), levels);
      next = await this.#await(
        (candidate, frame) => candidate.kind === 'plan-scope' || (candidate.kind === 'none' && frame.promptReady),
        'show that the change was made',
        LOOK_FIRST,
      );
    }
    if (next.kind === 'plan-scope') {
      await this.#choose(next, PLAN_SCOPE_ROW, 'the Plan-mode scope prompt');
      await this.#await(
        (candidate, frame) => candidate.kind === 'none' && frame.promptReady,
        'show that the change was made',
        LOOK_FIRST,
      );
    }
  }

  #assertExpressible(screen: CodexPickerScreen, target: CodexPickerTarget): void {
    const refusal = quickPickerRefusal(screen, target);
    if (refusal !== undefined) throw new CodexPickerDriveError(refusal);
  }

  /**
   * Observe until `accept` holds, or until the observation budget is spent. `step` completes "Codex did not …" and `then`
   * says what became of the setting: both are read by a person. What the pane showed last is the error's `cause`.
   */
  async #await(
    accept: (screen: CodexPickerScreen, frame: CodexPickerFrame) => boolean,
    step: string,
    then: string,
  ): Promise<CodexPickerScreen> {
    let last = 'no picker';
    const parkedCeiling = this.policy.maxStartupWaitObservations ?? CODEX_STARTUP_WAIT_OBSERVATIONS;
    let parked = 0;
    for (let observation = 0; observation < this.policy.maxObservations; ) {
      const frame = await this.transport.readPane();
      if (!frame.alive || frame.dead) throw new CodexPickerDriveError(`Codex ended before it could ${step}`);
      // Codex has not started yet, so nothing it could draw is late: wait without spending the budget.
      const starting = paneShowsStartupWait(frame.visible);
      if (starting && parked < parkedCeiling) {
        parked++;
        await this.sleeper.sleep(this.policy.settleMs);
        continue;
      }
      observation++;
      const screen = parseCodexPickerScreen(frame.visible);
      last = starting
        ? 'Codex still starting'
        : (screen.title ?? (frame.promptReady ? 'idle prompt' : 'unknown screen'));
      if (accept(screen, frame)) return screen;
      await this.sleeper.sleep(this.policy.settleMs);
    }
    throw new CodexPickerDriveError(`Codex did not ${step}${then}`, {
      cause: `${this.policy.maxObservations} looks${
        parked === 0 ? '' : ` after ${parked} of Codex still starting`
      } (last: ${last})`,
    });
  }

  /** Choose the target's row: by its digit where one reaches it, else by walking the cursor to it. */
  async #chooseModel(screen: CodexPickerScreen, target: CodexPickerTarget): Promise<void> {
    const row = modelRow(screen, target);
    const byDigit = row === undefined ? screen.scrolls !== true : row.number <= 9;
    const press = this.transport.sendCursorKey?.bind(this.transport);
    if (byDigit || press === undefined) return await this.#choose(screen, target.model, 'the model list', row);
    const wanted = [target.rowName, target.model].filter(name => name !== undefined);
    const start = screen.marked;
    let at = screen;
    for (let step = 0; step < MAX_CURSOR_STEPS && at.marked !== undefined; step++) {
      const marked = at.marked;
      const expected = { kind: at.kind, ...(at.title === undefined ? {} : { title: at.title }), row: marked };
      if (wanted.some(name => sameName(marked.name, name))) return await press('Enter', expected);
      if (step > 0 && marked.name === start?.name) break;
      await press('Down', expected);
      at = await this.#await(
        candidate =>
          candidate.kind === at.kind && candidate.marked !== undefined && candidate.marked.name !== marked.name,
        `move down its model list to ${target.model}`,
        NOTHING_CHANGED,
      );
    }
    throw new CodexPickerDriveError(`Codex's model list has no ${target.rowName ?? target.model}${NOTHING_CHANGED}`);
  }

  /** Send the digit for one named row on the CURRENT screen. */
  async #choose(
    screen: CodexPickerScreen,
    name: string,
    stage: string,
    row: CodexPickerRow | undefined = rowNamed(screen, name),
  ): Promise<void> {
    if (row === undefined) throw new CodexPickerDriveError(`Codex did not offer ${name} on ${stage}`);
    // Codex's list accepts single-digit shortcuts only. Do not degrade into arrow counting if a
    // catalog grows past nine: failing visibly is safer than selecting the wrong model.
    if (row.number > 9)
      throw new CodexPickerDriveError(`Codex picker row ${row.number} for ${name} is not safely addressable`);
    await this.transport.sendKey(String(row.number), {
      kind: screen.kind,
      ...(screen.title === undefined ? {} : { title: screen.title }),
      row,
    });
  }
}
