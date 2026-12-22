/**
 * THE DAEMON'S SIDE OF A PANE LOOK (FT-25): the turn watch already looks at every live pane, masks the frame and keeps its last
 * lines (`RunnerLook.status`). This hands that text to the Tail host (`tails.look`) so the tail's translator can read the pane,
 * without a second capture and without a second mask.
 *
 *   - ONE SLOT PER FERRET: a look goes out alone; while it is out, the newest look replaces an unsent one. Two looks of one
 *     ferret never overtake each other, and nothing is queued behind them.
 *   - SENT MEANS ANSWERED: a frame counts as sent only when the host answered it. A refusal, a lost answer, a new link (a new
 *     host process comes up as a new link) and a new attach (another harness, file or format) forget it.
 *   - A SCREEN THAT STANDS STILL is sent again every {@link LOOK_REPEAT_MS}: an idle ferret's last line may be written just AFTER
 *     the idle screen, and no new frame would ever correct it.
 *   - NO LINK, NO LOOK: a look with the host down is dropped, never kept. The next one comes with the turn watch's next tick.
 */
import type { BusPeer, BusRequestId, ProcessState } from '@ferretry/kernel/contract/bus';
import type { Clock } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import type { RunnerLook } from '../../contract/index.ts';
import type { TailsApi } from './api.ts';

/** An unchanged frame is sent again after this long. */
export const LOOK_REPEAT_MS = 30_000;
/** How long the host may take to answer one look. */
const LOOK_DEADLINE_MS = 5_000;

/** One look, as the turn watch took it. */
export interface PaneLook {
  /** The frame's digest: the same screen has the same one. */
  readonly frame: string;
  /** The masked last lines of the screen. */
  readonly text: string;
  readonly at: Instant;
}

/** The look the tail takes from a runner's look: its frame and its masked status text, or `undefined` when the runner gave one of them not. */
export const paneLookOf = (look: RunnerLook, at: Instant): PaneLook | undefined =>
  typeof look.frame === 'string' && typeof look.status === 'string'
    ? { frame: look.frame, text: look.status, at }
    : undefined;

export interface LookSenderDeps {
  readonly clock: Pick<Clock, 'nowMs'>;
  readonly newId: () => BusRequestId;
  /** What the tail of this ferret is attached to (its harness, file and format, as one text), or `undefined` when it has none. */
  readonly attached: (ferret: string) => string | undefined;
}

export interface LookSender {
  /** Offers the look of a ferret's pane; it goes out now, waits for the one in flight, or is dropped. Never throws. */
  offer(ferret: string, look: PaneLook): void;
  /** The Tail host's state changed: every older answer and every waiting look is forgotten. `peer` is read only when up. */
  onState(state: ProcessState, peer: () => BusPeer<TailsApi>): void;
  /** These are the ferrets that have a tail now: what is kept of any other is forgotten. */
  keep(ferrets: ReadonlySet<string>): void;
  /** How many answered frames are remembered. */
  remembered(): number;
}

interface Slot {
  inFlight: boolean;
  pending?: PaneLook;
}
interface Sent {
  readonly frame: string;
  readonly attachment: string;
  readonly atMs: number;
}

export function createLookSender(deps: LookSenderDeps): LookSender {
  const slots = new Map<string, Slot>();
  const sent = new Map<string, Sent>();
  let peer: BusPeer<TailsApi> | undefined;
  /** Counts links: an answer that belongs to an earlier one is not counted. */
  let link = 0;

  const forget = (ferret: string): void => {
    slots.delete(ferret);
    sent.delete(ferret);
  };

  const remember = (ferret: string, answered: Sent): void => {
    for (const [held, entry] of sent) if (answered.atMs - entry.atMs >= LOOK_REPEAT_MS) sent.delete(held);
    sent.set(ferret, answered);
  };

  const send = (ferret: string, slot: Slot, look: PaneLook, attachment: string, via: BusPeer<TailsApi>): void => {
    slot.inFlight = true;
    const mine = link;
    void via
      .call(
        deps.newId(),
        'tails.look',
        { ferretId: ferret, at: look.at, look: look.text },
        { deadlineMs: LOOK_DEADLINE_MS },
      )
      .then(answer => {
        if (mine !== link || slots.get(ferret) !== slot) return;
        slot.inFlight = false;
        if (answer.ok) remember(ferret, { frame: look.frame, attachment, atMs: deps.clock.nowMs() });
        const next = slot.pending;
        slot.pending = undefined;
        if (next !== undefined) offer(ferret, next);
      });
  };

  const offer = (ferret: string, look: PaneLook): void => {
    const attachment = deps.attached(ferret);
    if (peer === undefined) return;
    if (attachment === undefined) {
      forget(ferret);
      return;
    }
    const slot = slots.get(ferret) ?? { inFlight: false };
    slots.set(ferret, slot);
    if (slot.inFlight) {
      slot.pending = look;
      return;
    }
    const held = sent.get(ferret);
    if (
      held !== undefined &&
      held.frame === look.frame &&
      held.attachment === attachment &&
      deps.clock.nowMs() - held.atMs < LOOK_REPEAT_MS
    )
      return;
    send(ferret, slot, look, attachment, peer);
  };

  return {
    offer,
    onState: (state, via) => {
      link += 1;
      slots.clear();
      sent.clear();
      peer = state === 'up' ? via() : undefined;
    },
    keep: ferrets => {
      for (const ferret of [...new Set([...slots.keys(), ...sent.keys()])]) if (!ferrets.has(ferret)) forget(ferret);
    },
    remembered: () => sent.size,
  };
}
