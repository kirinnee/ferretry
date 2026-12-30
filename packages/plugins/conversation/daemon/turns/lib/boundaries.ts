/**
 * WHERE A TURN ENDS, for the `turn.ended` hook (§3.5).
 *
 * A ferret that was working and is now idle completed a round; one that was working and is now stopped failed it; a
 * round the owner interrupted ends as `interrupted` whichever way the ferret then settles. The only memory held is the
 * previous phase per ferret and when its round began: a restart costs at most one missed boundary, never a wrong one.
 *
 * A LAUNCH IS NOT A ROUND YET. Ferrets records it as working, with or without a message, and the first look at the idle screen follows it.
 * So a round that began with a launch stays OPEN over such a look. It ends, once, at the first idle look or the harness's own report of a
 * finished turn ({@link TurnBoundaries.reported}) that finds something written since the launch ({@link LaunchRound}): also a round so
 * short that no look saw it at work. A ferret seen at work again is in an ordinary round.
 *
 * What feeds it is Ferrets' `ferret.changed`: every write of a ferret's state is one look, so no round is missed
 * between two polls. The transcript and pane evidence of the full turn watcher (`./service.ts`) feeds the same
 * {@link TurnBoundaries.look} when its ports exist.
 */
export type TurnPhase = 'starting' | 'working' | 'idle' | 'stopped';

export interface TurnBoundary {
  readonly ferret: string;
  /** The round's own name: the instant it began, so one round is one turn however often it is looked at. */
  readonly turn: string;
  readonly outcome: 'completed' | 'interrupted' | 'failed';
  readonly endedAt: string;
}

/** Whether anything was written in the ferret's conversation from its launch to the look that found it idle. */
export type LaunchRound = (ferret: string, launchedAt: string, idleAt: string) => Promise<boolean>;

/** A launch's round no look has ended yet. */
interface OpenLaunch {
  readonly turn: string;
  readonly launchedAt: string;
  told: boolean;
}

interface Held {
  readonly phase: TurnPhase;
  /** When the launch began that this working phase, or this start, came from. */
  readonly launched?: string | undefined;
  /** Idle, and the round of its launch has not ended yet. */
  readonly open?: OpenLaunch | undefined;
  /** When the current round began; set while `phase` is `working`. */
  readonly began: string | undefined;
}

export class TurnBoundaries {
  readonly #held = new Map<string, Held>();
  readonly #interrupted = new Set<string>();

  constructor(
    private readonly emit: (boundary: TurnBoundary) => void,
    private readonly launchRound: LaunchRound = async () => true,
  ) {}

  /**
   * The owner interrupted this ferret's round; however it settles, it ends as interrupted. Only a round in progress is
   * marked: a stop at a ferret with no working round interrupted nothing, and a mark left behind would end the NEXT
   * round as interrupted when nobody stopped it.
   */
  markInterrupted(ferret: string): void {
    if (this.#held.get(ferret)?.phase === 'working') this.#interrupted.add(ferret);
  }

  /** One look at a ferret's phase. Emits when a round that was working has ended. */
  look(ferret: string, phase: TurnPhase, at: string): void {
    const before = this.#held.get(ferret);
    if (phase === 'working') {
      this.#held.set(ferret, {
        phase,
        began: before?.phase === 'working' ? before.began : at,
        launched: before?.launched,
      });
      return;
    }
    let open = phase === 'idle' ? before?.open : undefined;
    if (before?.phase === 'working' && before.began !== undefined && (phase === 'idle' || phase === 'stopped')) {
      const outcome = this.#interrupted.has(ferret) ? 'interrupted' : phase === 'idle' ? 'completed' : 'failed';
      if (outcome === 'completed' && before.launched !== undefined)
        open = { turn: before.began, launchedAt: before.launched, told: false };
      else this.emit({ ferret, turn: before.began, outcome, endedAt: at });
    }
    this.#interrupted.delete(ferret);
    this.#held.set(ferret, { phase, began: undefined, ...(phase === 'starting' ? { launched: at } : {}), open });
    if (open !== undefined) void this.#endLaunch(ferret, open, at);
  }

  /** The harness says a turn of this ferret ended. Only a launch's open round listens: every other end is seen by a look. */
  reported(ferret: string, at: string): void {
    const open = this.#held.get(ferret)?.open;
    if (open !== undefined) void this.#endLaunch(ferret, open, at);
  }

  /** Not known counts as a round: an end too many is asked about again by whoever hears it, one too few is never made good. */
  async #endLaunch(ferret: string, open: OpenLaunch, at: string): Promise<void> {
    if (open.told || !(await this.launchRound(ferret, open.launchedAt, at).catch(() => true))) return;
    // Two looks can ask at once, and the ferret can be gone meanwhile.
    const held = this.#held.get(ferret);
    if (open.told || held === undefined) return;
    open.told = true;
    if (held.open === open) this.#held.set(ferret, { ...held, open: undefined });
    this.emit({ ferret, turn: open.turn, outcome: 'completed', endedAt: at });
  }

  /** The round a ferret is in the middle of, named as `turn.ended` will name it. */
  current(ferret: string): string | undefined {
    const held = this.#held.get(ferret);
    return held?.phase === 'working' ? held.began : undefined;
  }

  /** Forgets a ferret that is gone. */
  forget(ferret: string): void {
    this.#held.delete(ferret);
    this.#interrupted.delete(ferret);
  }
}
