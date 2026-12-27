/**
 * THE DONE CHECK, ACTING (`done-check.ts` decides): one look over the fleet reads the ferrets that idle, asks, stops and tells.
 *
 * NO PROOF MEANS NO STOP. Every side effect is written down BEFORE it is made, ONE episode at a time (a fresh read of the
 * stored memory, a patch of that one ferret's row, a write: never a snapshot carried across ferrets), and checked again,
 * live, right before it: a COMPLETE roster, a positive fresh idle prompt, the same launch and the same idle turn as when the
 * question was asked, the same task evidence and the owner's setting still on. The stop itself goes through Ferrets'
 * conditional stop, which asks that check once more inside the ferret's own queue. A fact that cannot be read refuses; a step
 * that throws is journalled and left for the next look; a failed audit write never changes or loses a stored episode. Nothing
 * here throws at the caller.
 *
 * Pure but for its ports.
 */

import { OfflineRefusedError } from './offline-guard.ts';
import { TurnQuestionHeld } from './over-guard.ts';
import {
  DONE_ASK_MESSAGE,
  DONE_MAX_ASKS_PER_LOOK,
  DONE_MAX_STOPS_PER_LOOK,
  decideDone,
  decodeMemory,
  doneStopReason,
  doneVerdict,
  encodeMemory,
  idleLongEnough,
  type DoneEpisode,
  type DoneFerret,
  type DoneMay,
  type DoneMemory,
} from './done-check.ts';
import type { LeadOutcome, TellLead } from './lead-teller.ts';
import type { MachineMembersStore } from './machine-notices.ts';
import type { NudgeReceipt } from './remedy.ts';
import type { WardenAction } from './protocol.ts';
import { instantMs, isoFromMs } from './time.ts';
import { drivenMayRun } from './interactive-gate.ts';
import { isTerminalStatus, WARDEN_LABEL, type WardenSessionView } from './types.ts';

/** The owner's settings this look reads: the Warden is on, may nudge (the question) and may kill (the stop). */
export interface DoneConfig {
  readonly enabled: boolean;
  readonly mayNudge: boolean;
  readonly mayKill: boolean;
}

/** What a conditional stop came to: it ended the ferret, the ferret had moved to another launch, or the check was called off. */
type StopIfOutcome = 'stopped' | 'moved' | 'declined';

export interface DoneCheckPorts {
  config(): Promise<DoneConfig>;
  /** The roster read afresh and proved COMPLETE; `undefined` when it is incomplete or cannot be read. */
  fresh(): Promise<readonly WardenSessionView[] | undefined>;
  /** One ferret's facts as the rule reads them; `undefined` when they could not be read (a refusal). */
  facts(session: WardenSessionView, fleet: readonly WardenSessionView[]): Promise<DoneFerret | undefined>;
  /** Why a person's hands are on it right now, or `undefined`. Throws when it cannot be told (a refusal). */
  held(sessionId: string): Promise<string | undefined>;
  /** Since when it sits idle at its prompt, read right now; `undefined` when it does not, or it cannot be told (a refusal). */
  idleSince(sessionId: string): Promise<string | undefined>;
  /**
   * Whether its composer is PROVABLY empty right now: a fresh read of its pane at a ready prompt with nothing typed and nobody
   * typing. Anything else, or a read that cannot be made, is `false` (a refusal).
   */
  composerEmpty(sessionId: string): Promise<boolean>;
  /** Types the question; says whether Mailbox DELIVERED it. Throws when it did not take. */
  ask(sessionId: string, message: string): Promise<NudgeReceipt>;
  /**
   * A normal stop (the ferret's session and work folder stay as they are), made only while the ferret is still on `handle` and
   * only when `confirm` says yes inside Ferrets' queue for it. Throws when Ferrets rejected the stop.
   */
  stopIf(sessionId: string, handle: string, reason: string, confirm: () => Promise<boolean>): Promise<StopIfOutcome>;
  /** Whether the internet is DEFINITELY down right now: asked right before a question or a stop, which are then skipped with nothing changed. */
  offlineNow?(): Promise<boolean>;
  readonly lead: TellLead;
  readonly memory: MachineMembersStore;
  /** Lists an act under Recent actions. May throw: the audit never decides anything. */
  record(action: WardenAction): Promise<void>;
  readonly journal: { record(type: string, data: Readonly<Record<string, string | number | boolean>>): void };
  nowMs(): number;
}

/** How long a refused or failed stop is left alone before the next try. In memory: the persisted attempts bound it. */
const RETRY_MS = 5 * 60_000;

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What one look has spent: the fleet-wide asks and stops it may still make. */
interface Budget {
  asks: number;
  stops: number;
}

export class WardenDoneCheck {
  private readonly pausedAt = new Map<string, number>();
  /** Writes to the stored episodes run one at a time, each a fresh read, one patched row and a write. */
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly ports: DoneCheckPorts) {}

  /** One look. Total. */
  async look(): Promise<void> {
    try {
      const config = await this.ports.config();
      if (!config.enabled) return;
      const may: DoneMay = { ask: config.mayNudge, stop: config.mayKill };
      const fleet = await this.ports.fresh();
      if (fleet === undefined) return;
      const byId = new Map(fleet.map(session => [session.config.id, session]));
      const ids = new Set<string>(Object.keys(await this.stored()));
      for (const session of fleet) if (this.candidate(session)) ids.add(session.config.id);
      const budget: Budget = { asks: 0, stops: 0 };
      for (const id of ids) {
        try {
          await this.one(id, byId.get(id), fleet, may, budget);
        } catch (error) {
          this.ports.journal.record('fleet.warden_done_failed', {
            sessionId: id,
            reason: reasonOf(error).slice(0, 200),
          });
        }
      }
    } catch (error) {
      this.ports.journal.record('fleet.warden_done_failed', { reason: reasonOf(error).slice(0, 200) });
    }
  }

  /** The cheap test made before anything more is read of a ferret: an autonomous one, live, idle at its prompt for a while. */
  private candidate(session: WardenSessionView): boolean {
    return (
      drivenMayRun('done-check', session.config.mode) &&
      session.config.label !== WARDEN_LABEL &&
      session.config.wardenLineage !== true &&
      !isTerminalStatus(session.state.status) &&
      session.state.turnState === 'your-turn' &&
      idleLongEnough(session.state.turnStateAt, this.ports.nowMs())
    );
  }

  private async stored(): Promise<DoneMemory> {
    return decodeMemory(await this.ports.memory.read());
  }

  /** Changes ONE ferret's episode (or removes it): a fresh read, its row patched, a write. Never a snapshot of the others. */
  private async patch(id: string, episode: DoneEpisode | undefined): Promise<void> {
    const run = this.writes
      .catch(() => undefined)
      .then(async () => {
        const { [id]: _gone, ...rest } = await this.stored();
        await this.ports.memory.write(encodeMemory(episode === undefined ? rest : { ...rest, [id]: episode }));
      });
    this.writes = run;
    await run;
  }

  private async one(
    id: string,
    session: WardenSessionView | undefined,
    fleet: readonly WardenSessionView[],
    may: DoneMay,
    budget: Budget,
  ): Promise<void> {
    const episode = (await this.stored())[id];
    const gone = session === undefined || isTerminalStatus(session.state.status);
    // A live ferret whose facts cannot be read is left exactly as it is.
    const ferret = gone ? undefined : await this.ports.facts(session, fleet);
    if (!gone && ferret === undefined) return;
    const step = decideDone(ferret ?? this.endedView(id, session), episode, this.ports.nowMs(), may);
    if (step.do === 'none') return;
    if (step.do === 'forget') {
      this.pausedAt.delete(id);
      await this.patch(id, undefined);
      return;
    }
    if (step.do === 'keep') {
      await this.patch(id, step.episode);
      return;
    }
    if (step.do === 'tell') {
      await this.tell(id, step.episode, step.unproven);
      return;
    }
    if (this.paused(id)) return;
    if ((await this.ports.offlineNow?.().catch(() => false)) === true) return;
    if (step.do === 'ask') {
      if (budget.asks >= DONE_MAX_ASKS_PER_LOOK) return;
      budget.asks += 1;
      await this.ask(id, step.episode);
      return;
    }
    if (budget.stops >= DONE_MAX_STOPS_PER_LOOK) return;
    budget.stops += 1;
    await this.stop(id, step.episode);
  }

  /** The little the rule reads of a ferret that has ended or is gone: that it is stopped. */
  private endedView(id: string, session: WardenSessionView | undefined): DoneFerret | undefined {
    return session === undefined
      ? undefined
      : {
          sessionId: id,
          name: session.config.teammate ?? id,
          launch: '',
          handle: undefined,
          state: 'stopped',
          mode: 'auto',
          reviewer: false,
          waiting: false,
          finished: false,
          work: 'unproven',
          liveHelpers: 0,
          pending: 'unknown',
          held: undefined,
          task: undefined,
        };
  }

  private paused(id: string): boolean {
    const at = this.pausedAt.get(id);
    return at !== undefined && this.ports.nowMs() - at < RETRY_MS;
  }

  private act(id: string, action: 'nudge' | 'stop', outcome: 'done' | 'held' | 'failed', detail: string): WardenAction {
    return { at: isoFromMs(this.ports.nowMs()), sessionId: id, action, outcome, by: 'warden', actor: 'auto', detail };
  }

  /** The audit line. A failure is journalled and changes nothing: no stored episode depends on it. */
  private async audit(action: WardenAction): Promise<void> {
    try {
      await this.ports.record(action);
    } catch (error) {
      this.ports.journal.record('fleet.warden_done_audit_failed', {
        sessionId: action.sessionId,
        reason: reasonOf(error).slice(0, 200),
      });
    }
  }

  /**
   * Whether the evidence still stands, read afresh and in full: the owner's settings still on, the roster COMPLETE, the ferret
   * on the same launch and runner handle, positively idle on the SAME idle turn as when the question was asked, and the same task
   * fact. Anything that cannot be read, or that moved, is a no.
   */
  private async holds(id: string, episode: DoneEpisode, act: 'ask' | 'stop'): Promise<boolean> {
    try {
      const fleet = await this.ports.fresh();
      const session = fleet?.find(each => each.config.id === id);
      if (fleet === undefined || session === undefined || isTerminalStatus(session.state.status)) return false;
      const live = await this.ports.facts(session, fleet);
      if (live === undefined || live.launch !== episode.launch || live.handle !== episode.handle) return false;
      if (instantMs(live.idleSince ?? '') !== episode.idleAt) return false;
      const verdict = doneVerdict(live, this.ports.nowMs());
      if (!('suspect' in verdict) || verdict.suspect.key !== episode.key) return false;
      // All of that took time. What can change under it is read once more, ONE AFTER THE OTHER, the slowest first: whether a person
      // holds it, then the owner's settings, then that its composer is empty (somebody's unsent words), and the PROMPT LAST,
      // alone, because the ferret's own next turn writes it at any moment, outside Ferrets' queue.
      const held = await this.ports.held(id);
      const config = await this.ports.config();
      if (held !== undefined || !config.enabled || !config.mayKill || (act === 'ask' && !config.mayNudge)) return false;
      if (!(await this.ports.composerEmpty(id))) return false;
      return instantMs((await this.ports.idleSince(id)) ?? '') === episode.idleAt;
    } catch {
      return false;
    }
  }

  /** The question: written down first, checked live, then typed once. Only a DELIVERED one starts the ten minutes. */
  private async ask(id: string, episode: DoneEpisode): Promise<void> {
    await this.patch(id, episode);
    if (!(await this.holds(id, episode, 'ask'))) {
      this.ports.journal.record('fleet.warden_done_held', { sessionId: id, act: 'ask' });
      await this.patch(id, undefined);
      return;
    }
    let delivered = false;
    let failure: string | undefined;
    try {
      delivered = (await this.ports.ask(id, DONE_ASK_MESSAGE)).delivered;
    } catch (error) {
      // Refused at the call because the internet went, or not the Warden's this idle: nothing was asked, so the write-ahead is
      // taken back and the question is asked online, or at the next idle the judge does not hold.
      if (error instanceof OfflineRefusedError || error instanceof TurnQuestionHeld) {
        await this.patch(id, undefined);
        return;
      }
      failure = reasonOf(error);
    }
    await this.patch(id, { ...episode, phase: delivered ? 'asked' : 'answered', at: this.ports.nowMs() });
    if (failure !== undefined)
      await this.audit(this.act(id, 'nudge', 'failed', `The question did not take: ${failure}.`));
    else if (delivered) await this.audit(this.act(id, 'nudge', 'done', `Asked "are you done?": ${episode.text}.`));
    else await this.audit(this.act(id, 'nudge', 'held', 'The question was not delivered, so no stop will follow it.'));
  }

  /** The stop: written down first, then made only if Ferrets' queue confirms the evidence again; the lead is told once it landed. */
  private async stop(id: string, episode: DoneEpisode): Promise<void> {
    const stopping: DoneEpisode = { ...episode, phase: 'stopping', attempts: episode.attempts + 1 };
    await this.patch(id, stopping);
    // No stop of ours ended it: the question stands again.
    const asked: DoneEpisode = { ...stopping, phase: 'asked' };
    let outcome: StopIfOutcome;
    let confirmed = false;
    try {
      outcome = await this.ports.stopIf(
        id,
        episode.handle,
        doneStopReason(episode),
        async () => (confirmed = await this.holds(id, episode, 'stop')),
      );
    } catch (error) {
      // Refused at the call because the internet went: nothing was stopped, so no attempt is spent and nothing is audited.
      if (error instanceof OfflineRefusedError) {
        await this.patch(id, { ...asked, attempts: episode.attempts });
        return;
      }
      // The ferret may have ended all the same (the error can come after it), so the row keeps saying a stop was being made.
      this.pausedAt.set(id, this.ports.nowMs());
      await this.audit(this.act(id, 'stop', 'failed', `The stop did not take: ${reasonOf(error)}.`));
      return;
    }
    if (outcome === 'moved') {
      // Relaunched since the question: another life, nothing said or counted before it carries over.
      await this.patch(id, undefined);
      return;
    }
    if (outcome === 'declined') {
      this.pausedAt.set(id, this.ports.nowMs());
      this.ports.journal.record('fleet.warden_done_held', { sessionId: id, act: 'stop' });
      // Nothing was tried on the ferret, so no attempt is spent: what could not be proved now may be proved after the pause.
      await this.patch(id, { ...asked, attempts: episode.attempts });
      return;
    }
    // Ferrets also returns OK for an already-ended target, without calling confirm. We stopped nothing.
    if (!confirmed) {
      await this.patch(id, { ...asked, phase: 'answered' });
      return;
    }
    this.ports.journal.record('fleet.warden_done_stopped', { sessionId: id });
    const stopped: DoneEpisode = { ...stopping, phase: 'stopped', at: this.ports.nowMs() };
    await this.patch(id, stopped);
    await this.audit(this.act(id, 'stop', 'done', `Stopped: ${doneStopReason(episode)}.`));
    await this.tell(id, stopped);
  }

  /**
   * One word to the lead (or the owner's quiet notice when there is none); `told` is recorded once it is taken. `unproven`: it ended
   * while a stop was being made and nothing says whose end it was, so the Warden does not claim it.
   */
  private async tell(id: string, episode: DoneEpisode, unproven = false): Promise<void> {
    const outcome = await this.ports
      .lead({
        sessionId: id,
        causeKey: `finished:${episode.launch}:${episode.key}`,
        cause: { kind: 'finished', fact: episode.text, ...(unproven ? { unproven: true as const } : {}) },
      })
      .catch((): LeadOutcome => 'unsent');
    if (outcome !== 'unsent') await this.patch(id, { ...episode, phase: 'told' });
  }
}
