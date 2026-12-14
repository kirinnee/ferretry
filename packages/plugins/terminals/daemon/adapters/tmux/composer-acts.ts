import { sameTypedText } from '@ferretry/std';
import type {
  RunnerComposerAppended,
  RunnerComposerCleared,
  RunnerComposerSubmitted,
  RunnerHeldAt,
  RunnerPaneObservation,
} from '@ferretry/core-ferrets/contract';
import {
  composerInput,
  composerRows,
  composerTransport,
  type DeliveryFrame,
  draftBlockingReadiness,
  frameCursor,
  lonePasteOf,
  type PaneHold,
  paneBlockingDialog,
  paneBlockingPermission,
  paneBlockingPrompt,
  paneHoldOf,
  paneShowsActiveWork,
  paneShowsCompacting,
  PASTE_PLACEHOLDER_PATTERN,
  PASTE_TRANSPORT_CHARS,
  paneShowsStartupWait,
  readComposer,
  showsPayload,
  type TmuxController,
} from '../../lib/tmux/index.ts';
import type { ScreenPin, ScreenRow } from '../../lib/tmux/write-guard.ts';
import { captureFrame, type DeliverySleep } from './composer-fill.ts';

/**
 * The send path's reads and composer keys over one ferret pane (today's `TmuxSendTerminal.observe`, `heldAt`,
 * `clearComposer` and `submitComposer`, copied: no new tmux behaviour). The controller it is given is the runner's
 * GUARDED binding, so every key goes through `kernel.act` on that exact pane and is re-checked in the write; this file
 * never opens a pane of its own.
 */

/** What a frame's composer holds as input, at a pane where Enter submits it: `undefined` at any other pane or an empty box. */
function pressableInput(frame: DeliveryFrame): string | undefined {
  if (!frame.alive || frame.dead || paneShowsActiveWork(frame.visible) || paneShowsStartupWait(frame.visible))
    return undefined;
  if (
    paneBlockingPrompt(frame.visible) !== undefined ||
    paneBlockingPermission(frame.visible) !== undefined ||
    paneBlockingDialog(frame.visible) !== undefined
  )
    return undefined;
  const composer = readComposer(frame.visible, frameCursor(frame));
  if (frame.screen !== undefined && (!frame.screen.atPrompt || frame.screen.working || composer?.placeholder !== false))
    return undefined;
  if (composer === undefined || composer.placeholder === true) return undefined;
  return composerInput(composer);
}

/** Whether a frame's composer holds this payload and nothing else, at a pane where Enter submits it. */
function holdsExactly(frame: DeliveryFrame, text: string, strict = false): boolean {
  const input = pressableInput(frame);
  if (input === undefined) return false;
  // &B153's strict press: the whole of `text` exactly as typed, however the TUI wrapped it — nothing clipped, added or
  // edited, whitespace included (`sameTypedText`; review of PR 3357: "123 456" in the box is not our "123456").
  if (strict) return sameTypedText(input, text);
  return showsPayload(input, text) || (composerTransport(text) === 'paste' && lonePasteOf(input, text));
}

const ANY_CHIP = new RegExp(PASTE_PLACEHOLDER_PATTERN, 'iu');
/** A rule drawn flush left, the way Claude draws the rules above and below its composer. */
const FLUSH_RULE = /^[─━]{3,}/u;
/** Claude's prompt row: its glyph in the first column, then a (no-break) space. */
const CLAUDE_PROMPT_ROW = /^[❯>][\s ]/u;
/**
 * Characters one terminal cell wide for certain: printable Latin, Greek, Cyrillic and the like (no combining marks),
 * the no-break space Claude draws after its glyph, and the glyph itself. A row with anything else is not pinned: where
 * its cursor should sit cannot be told without a width table, and a merge is never worth a guess.
 */
const NARROW = /^[ -~ -˿Ͱ-ჿ❯]*$/u;

/**
 * The words that may be merged after a rewind: one line, short enough that Claude draws a paste of it AS TEXT. A
 * longer or multi-line paste may collapse to a `[Pasted text …]` chip, and a chip shows only a counter and a line
 * count — nothing that proves it holds these words (review of PR 3394, finding 2) — so it is never merged.
 */
function mergeableAddition(base: string, addition: string): boolean {
  return (
    addition.trim() !== '' &&
    !addition.includes('\n') &&
    !addition.includes('\r') &&
    `\n${addition}`.length <= PASTE_TRANSPORT_CHARS &&
    !ANY_CHIP.test(addition) &&
    !ANY_CHIP.test(base)
  );
}

/**
 * A frame's composer as rows tmux can pin in the write itself (`ScreenPin`), or `undefined` when it is not POSITIVELY a
 * whole Claude composer with the cursor at the very end of its text (review of PR 3394, finding 3): the flush-left rule
 * Claude draws right above the prompt row and right below the last row both visible (a head-clipped frame, a pager or
 * a quoted continuation read as the prompt has no such pair), every row holding text that appears nowhere higher on the
 * screen (tmux's search answers the first row that matches), and the cursor on the last row right after its last
 * character (a person who arrowed back into the text would have the paste land inside it).
 */
function claudeComposerPin(frame: DeliveryFrame): ScreenPin | undefined {
  if (frame.cursorX === undefined || frame.cursorY === undefined) return undefined;
  const lines = frame.visible.replaceAll('\r\n', '\n').split('\n');
  const rows = composerRows(frame.visible);
  if (rows === undefined || rows.first < 1) return undefined;
  const above = lines[rows.first - 1] ?? '';
  const below = lines[rows.last + 1] ?? '';
  if (!FLUSH_RULE.test(above) || !FLUSH_RULE.test(below) || !CLAUDE_PROMPT_ROW.test(lines[rows.first] ?? ''))
    return undefined;
  const last = (lines[rows.last] ?? '').trimEnd();
  if (!NARROW.test(last) || frame.cursorY !== rows.last || frame.cursorX !== [...last].length) return undefined;
  const pinned: ScreenRow[] = [];
  for (let row = rows.first; row <= rows.last; row += 1) {
    const text = (lines[row] ?? '').trimEnd();
    if (text.trim() === '' || lines.slice(0, row).some(line => line.trimEnd() === text)) return undefined;
    pinned.push({ row, text });
  }
  return { cursorColumn: frame.cursorX, cursorRow: frame.cursorY, rows: pinned };
}

/** The composer of a frame where Enter submits it, pinned, when it holds exactly `text` as typed; else `undefined`. */
function pinnedHolding(frame: DeliveryFrame, text: string): ScreenPin | undefined {
  const input = pressableInput(frame);
  return input !== undefined && sameTypedText(input, text) ? claudeComposerPin(frame) : undefined;
}

const squeeze = (value: string): string => value.normalize('NFC').replace(/\s+/gu, '');

/** True while what the composer holds is the start of the payload: what erasing from its end leaves. */
function erasing(shown: string, text: string): boolean {
  return squeeze(text).startsWith(squeeze(shown));
}

/** How the composer keys are paced and bounded. */
export interface ComposerKeySettings {
  /** Erase keys allowed beyond the two each line of the payload needs (each is verified by a fresh read). */
  readonly clearMargin: number;
  /** Frames to look at after one Enter before calling the payload still held. */
  readonly submitPolls: number;
  /** How long to let a key take effect before looking again. */
  readonly pollMs: number;
}

const COMPOSER_KEYS: ComposerKeySettings = { clearMargin: 2, submitPolls: 8, pollMs: 250 };

/** What a frame shows, as the send path reads it (the prompt text is NOT yet masked: the runner masks it). */
function observationOf(frame: DeliveryFrame): RunnerPaneObservation {
  // A composer under Codex's `Waiting for startup` line holds a message Codex already accepted, not a draft.
  const draft = draftBlockingReadiness(frame);
  // A permission prompt blocks a send as surely as a dialog: a message typed into its choice list could pick a row.
  const blocking =
    paneBlockingPrompt(frame.visible) ?? paneBlockingPermission(frame.visible) ?? paneBlockingDialog(frame.visible);
  return {
    alive: frame.alive,
    dead: frame.dead,
    promptReady: frame.promptReady,
    activeWork: paneShowsActiveWork(frame.visible),
    compacting: paneShowsCompacting(frame.visible),
    startupParked: paneShowsStartupWait(frame.visible),
    ...(blocking === undefined ? {} : { blockingPrompt: blocking }),
    ...(draft === undefined ? {} : { draft }),
  };
}

export class ComposerActs {
  constructor(
    private readonly tmux: TmuxController,
    private readonly session: string,
    private readonly sleep: DeliverySleep,
    private readonly keys: ComposerKeySettings = COMPOSER_KEYS,
  ) {}

  async observe(): Promise<RunnerPaneObservation> {
    return observationOf(await captureFrame(this.tmux, this.session));
  }

  /**
   * Where the visible pane holds the payload: typed in the composer, or in the harness's own queue. Read from those two
   * places only. A queue that runs past the top of the pane THROWS rather than answering "not held": the payload may be
   * in the part that cannot be seen, and "not held" is what licenses typing it again.
   */
  async heldAt(text: string): Promise<RunnerHeldAt | undefined> {
    const hold = await this.hold(text);
    if (hold === 'unknown')
      throw new Error("the agent's queue runs past what its pane shows, so a held message cannot be ruled out");
    return hold === 'absent' ? undefined : hold;
  }

  private async hold(text: string): Promise<PaneHold> {
    const frame = await captureFrame(this.tmux, this.session);
    return paneHoldOf(frame.visible, frameCursor(frame), text, composerTransport(text) === 'paste');
  }

  /**
   * Erases the payload from the composer, one `C-u` at a time, reading the composer before each key. `BSpace` is never
   * sent. Between keys the composer must still be the payload or a shrinking prefix of it, and anything else stops the
   * clear, so a person who typed beside it keeps their draft.
   */
  async clearComposer(text: string): Promise<RunnerComposerCleared> {
    const paste = composerTransport(text) === 'paste';
    let rounds = 2 * text.split('\n').length + this.keys.clearMargin;
    for (let round = 0; round <= rounds; round += 1) {
      const frame = await captureFrame(this.tmux, this.session);
      // A parked composer holds a message Codex already accepted: C-u would erase text that is about to be sent.
      if (paneShowsStartupWait(frame.visible)) return 'stuck';
      const composer = readComposer(frame.visible, frameCursor(frame));
      if (
        frame.screen !== undefined &&
        (!frame.screen.atPrompt || frame.screen.working || composer?.placeholder === undefined)
      )
        return 'stuck';
      if (composer?.placeholder === undefined) return 'stuck';
      if (round === 0)
        rounds = 2 * Math.max(text.split('\n').length, composer.text.split('\n').length) + this.keys.clearMargin;
      const input = composerInput(composer);
      if (input === '') return round === 0 ? 'absent' : 'cleared';
      const ours = showsPayload(input, text) || (paste && composer.pasted);
      if (!ours && (round === 0 || !erasing(input, text))) return round === 0 ? 'foreign' : 'stuck';
      if (round === rounds) break;
      await this.tmux.sendKey(this.session, 'C-u');
      await this.sleep(this.keys.pollMs);
    }
    return 'stuck';
  }

  /** One Enter, for a composer holding exactly the payload on a frame captured right before the key, then watched. */
  async submitComposer(text: string, strict = false): Promise<RunnerComposerSubmitted> {
    if (!holdsExactly(await captureFrame(this.tmux, this.session), text, strict)) return 'absent';
    await this.tmux.sendKey(this.session, 'Enter');
    for (let poll = 0; poll < this.keys.submitPolls; poll += 1) {
      await this.sleep(this.keys.pollMs);
      if ((await this.hold(text)) !== 'composer') return 'submitted';
    }
    return 'holding';
  }

  /**
   * A speech-wins rewind merged with the words that followed it. Nothing is typed unless a frame captured right before
   * the first key shows a whole Claude composer holding exactly `base` with the cursor at its end, at a pane where Enter
   * submits it; then a newline and `addition` are pasted AFTER it (`base` is never erased) by a write tmux makes ONLY
   * while those very rows, that cursor and no mode are still on the pane (`pin`, compared in the write). The box is read
   * again until it shows exactly `base` and the addition as text; the ONE Enter is pinned the same way to the rows that
   * frame showed. Anything unproven presses no Enter (`stuck`, the words left where they are).
   *
   * `pin` hands the runner's guarded binding the screen its next write may go onto. A binding that cannot compare one
   * must refuse every write it is not handed a pin for.
   */
  async appendAndSubmitComposer(
    base: string,
    addition: string,
    pin: (screen: ScreenPin) => void,
  ): Promise<RunnerComposerAppended> {
    if (!mergeableAddition(base, addition)) return 'absent';
    const before = pinnedHolding(await captureFrame(this.tmux, this.session), base);
    if (before === undefined) return 'absent';
    pin(before);
    try {
      await this.tmux.paste(this.session, `\n${addition}`);
    } catch {
      // The pinned write refused (the box changed, a mode, another program): tmux typed nothing.
      return 'absent';
    }
    let landed: ScreenPin | undefined;
    for (let poll = 0; poll < this.keys.submitPolls && landed === undefined; poll += 1) {
      await this.sleep(this.keys.pollMs);
      landed = pinnedHolding(await captureFrame(this.tmux, this.session), `${base}\n${addition}`);
    }
    if (landed === undefined) return 'stuck';
    pin(landed);
    try {
      await this.tmux.sendKey(this.session, 'Enter');
    } catch {
      // The box changed after the frame that proved it: no Enter went, and the words stay where they are.
      return 'stuck';
    }
    for (let poll = 0; poll < this.keys.submitPolls; poll += 1) {
      await this.sleep(this.keys.pollMs);
      const frame = await captureFrame(this.tmux, this.session);
      if (paneShowsActiveWork(frame.visible)) return 'submitted';
      const composer = readComposer(frame.visible, frameCursor(frame));
      if (composer !== undefined && composerInput(composer) === '') return 'submitted';
    }
    return 'holding';
  }
}
