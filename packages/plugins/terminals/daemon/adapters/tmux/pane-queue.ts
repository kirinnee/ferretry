/**
 * Getting a message into a busy pane's own queue, and knowing it is being held.
 *
 * This is the IO half of `lib/tmux/queue.ts`: it captures frames, sends keys and sleeps between
 * observations, while every judgement about what a frame MEANS is made in the domain module.
 *
 * The composer is filled through the SAME evidence loop the delivery adapter uses, because the two
 * share the only hard part — proving text actually landed in a TUI that may be repainting. What
 * differs is everything after the fill: this path wants the payload to turn up in the harness's own
 * queue, and says so only when the pane shows it there.
 */

import { SEND_NOW_CHORDS, type SendNowChord } from '@ferretry/core-ferrets/contract';
import {
  composerHoldsOtherText,
  composerInput,
  composerLanding,
  countlessPasteOf,
  frameCursor,
  needsQueueKey,
  PaneMovedError,
  queuedWhere,
  readComposer,
  slashMenuOtherCommand,
  type TmuxController,
} from '../../lib/tmux/index.ts';
import {
  type ComposerLanding,
  ComposerUnconfirmedError,
  captureFrame,
  type DeliverySleep,
  fillComposerLanding,
} from './composer-fill.ts';
import { blockedByDialog } from './pane-delivery.ts';

export interface PaneQueueOptions {
  /** Times the composer may be filled from scratch. */
  readonly composerAttempts?: number;
  /** How long a fill looks for its payload when the pane draws promptly. */
  readonly windowMs?: number;
  /** The longest a fill looks for its payload, reached only by a pane that draws late or not at all. */
  readonly stalledWindowMs?: number;
  /** How long past the pane's first repaint a fill keeps looking. */
  readonly settleMs?: number;
  /** How long to wait between observations. */
  readonly pollMs?: number;
  /** How long to let the submit key take effect before looking for the queue hint. */
  readonly submitSettleMs?: number;
  /** How long to let the queue key take effect before the final proof. */
  readonly queueKeySettleMs?: number;
  /** Times a submit key that met a moving screen (nothing reached the pane) is decided again. */
  readonly movedLooks?: number;
}

/** The wait before each of those looks. */
const MOVED_LOOK_MS = 10;

const DEFAULTS = {
  // One: after a typing, only a PERSON (a forced retry) types the same send into this pane again —
  // the owner's Mac showed one message typed three times by fills that each read the composer empty.
  composerAttempts: 1,
  windowMs: 6_000,
  stalledWindowMs: 12_000,
  settleMs: 2_000,
  pollMs: 250,
  submitSettleMs: 500,
  queueKeySettleMs: 300,
  movedLooks: 12,
} as const;

/** Whether `keys` is exactly one of the chords a harness may name (`SEND_NOW_CHORDS`). */
function isSendNowChord(keys: readonly string[]): boolean {
  return SEND_NOW_CHORDS.some(chord => chord.length === keys.length && chord.every((key, at) => key === keys[at]));
}

/** A message could not be put into the pane's queue, and the message says which half failed. */
class PaneQueueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaneQueueError';
  }
}

/**
 * What a busy-pane transport proved.
 *
 * `held` — the harness shows it in its own queue. `typed` — it is still in the composer after the
 * submit and queue keys, which a TUI will NOT send on its own when the turn ends. `left` — it left
 * the composer and no queue shows it: the keys were taken, and only the transcript can say where to.
 * That is the ordinary answer from Codex 0.163, whose Enter mid-turn steers the message straight
 * into the running turn (measured), and from a pane that went idle between the fill and the submit —
 * in both the message was submitted, so failing the send would report a delivered message as lost.
 */
export type PaneQueueOutcome = 'held' | 'typed' | 'left';

export class TmuxPaneQueue {
  private readonly settings: Required<PaneQueueOptions>;

  constructor(
    private readonly tmux: TmuxController,
    private readonly sleep: DeliverySleep,
    options: PaneQueueOptions = {},
  ) {
    this.settings = { ...DEFAULTS, ...options };
  }

  /**
   * Put `text` into the pane's queue and report what the pane proves about it.
   *
   * The proof at the end is not optional politeness. Without it a submit that landed on a prompt that
   * had just gone idle would be reported as `queued`, and the caller would wait at a turn boundary
   * for a message the harness consumed seconds earlier.
   */
  async queue(
    session: string,
    text: string,
    sendNow?: SendNowChord,
    beforeWrite?: () => Promise<void>,
  ): Promise<PaneQueueOutcome> {
    // Checked before ANY key: a chord that is not one a harness may name is never pressed (a lone `C-s` stashes the draft).
    if (sendNow !== undefined && !isSendNowChord(sendNow)) throw new PaneQueueError('that is not a send-now chord');
    const { evidence, chip } = await this.fill(session, text, beforeWrite);
    for (let looks = this.settings.movedLooks, refused = false; ; looks -= 1) {
      // Somebody typed beside the payload after the fill: Enter would queue their words with it (B144).
      const before = await captureFrame(this.tmux, session);
      // &B153: a prompt or dialog that came up after the fill would take Enter as its answer.
      if (blockedByDialog(before.visible))
        throw new ComposerUnconfirmedError(
          `the message was typed into tmux session ${session}, and a prompt came up on screen before Enter; Enter was not pressed`,
          1,
        );
      // Enter runs the LIT ROW of an open slash menu, not the words typed: a half-typed `/cl` would run `/clear`.
      const otherCommand = slashMenuOtherCommand(before.visible, text);
      if (otherCommand !== undefined)
        throw new ComposerUnconfirmedError(
          `the message was typed into tmux session ${session}, and a menu is open whose lit row is ${otherCommand}, not the command written; Enter was not pressed`,
          1,
        );
      // &B153: except the countless chip (`[Pasted text #30]`) Claude draws a one-line paste as, carrying the counter the
      // fill read off the very frame that proved its own paste landed in an empty composer — the chip has no count.
      // A person who replaced it draws a new counter.
      const ownChip =
        chip !== undefined &&
        countlessPasteOf(composerInput(readComposer(before.visible, frameCursor(before))), text) === chip;
      if (!ownChip && composerHoldsOtherText(before.visible, frameCursor(before), text))
        throw new ComposerUnconfirmedError(
          `the message was typed into tmux session ${session}, and other text joined it in the composer before Enter; Enter was not pressed`,
          1,
        );
      // The row moved under the refused key, so what is on screen now is proven anew: the message is seen in the composer, or no key is pressed.
      if (refused && composerLanding(before, text, evidence === 'placeholder') !== evidence)
        throw new ComposerUnconfirmedError(
          `the message was typed into tmux session ${session}, and the screen changed before Enter; Enter was not pressed`,
          1,
        );
      try {
        // A harness that names a send-now chord sends with it, as ONE key press (never Enter, and never a lone key of it): the
        // text leaves the composer, the running turn is cut and the message starts the next one.
        if (sendNow === undefined) await this.tmux.sendKey(session, 'Enter');
        else await this.tmux.sendKeys(session, sendNow);
        break;
      } catch (error) {
        // A new line of the answer came between the look and the key: tmux says it sent none, so it is decided again on a fresh frame.
        if (!(error instanceof PaneMovedError) || looks === 0)
          throw new PaneQueueError(`tmux could not submit into the queue of session ${session}`);
        refused = true;
        await this.sleep(MOVED_LOOK_MS);
      }
    }
    await this.sleep(this.settings.submitSettleMs);
    let frame = await captureFrame(this.tmux, session);
    // Tab moves a selection in a prompt that came up meanwhile: it is pressed only at an undialogued pane.
    if (sendNow === undefined && needsQueueKey(frame, text, evidence) && !blockedByDialog(frame.visible)) {
      await this.tmux.sendKey(session, 'Tab');
      await this.sleep(this.settings.queueKeySettleMs);
      frame = await captureFrame(this.tmux, session);
    }
    const where = queuedWhere(frame, text, evidence);
    if (where === 'queue') return 'held';
    return where === 'composer' ? 'typed' : 'left';
  }

  private async fill(session: string, text: string, beforeWrite?: () => Promise<void>): Promise<ComposerLanding> {
    return await fillComposerLanding(this.tmux, this.sleep, this.settings, session, text, beforeWrite);
  }
}
