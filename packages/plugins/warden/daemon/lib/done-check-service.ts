/**
 * THE DONE CHECK, ACTING (`done-check.ts` decides): one look over the fleet reads the ferrets that idle, asks, stops and tells.
 *
 * Every side effect is written down BEFORE it is made and checked again, live, right before it (the facts are read a second
 * time and must still say the same), the way the stuck ladder does it. A fact that cannot be read refuses; a step that
 * throws is journalled and left for the next look; nothing here throws at the caller.
 *
 * Pure but for its ports.
 */

import {
  DONE_ASK_MESSAGE,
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
import { isoFromMs } from './time.ts';
import { isTerminalStatus, WARDEN_LABEL, type WardenSessionView } from './types.ts';

/** Why the owner's settings let this look act: the Warden is on, may nudge (the question) and may kill (the stop). */
export interface DoneConfig {
  readonly enabled: boolean;
  readonly mayNudge: boolean;
  readonly mayKill: boolean;
}

export interface DoneCheckPorts {
  config(): Promise<DoneConfig>;
  /** Every ferret, live and ended. Throws when it cannot be read. */
  fleet(): Promise<readonly WardenSessionView[]>;
  /** One ferret's facts as the rule reads them; `undefined` when they could not be read (a refusal). */
  facts(session: WardenSessionView, fleet: readonly WardenSessionView[]): Promise<DoneFerret | undefined>;
  /** Types the question; says whether Mailbox DELIVERED it. Throws when it did not take. */
  ask(sessionId: string, message: string): Promise<NudgeReceipt>;
  /** A normal stop: the ferret's session and work folder stay as they are. Throws when it did not take. */
  stop(sessionId: string, reason: string): Promise<void>;
  readonly lead: TellLead;
  readonly memory: MachineMembersStore;
  /** Lists an act under Recent actions. */
  record(action: WardenAction): Promise<void>;
  readonly journal: { record(type: string, data: Readonly<Record<string, string | number | boolean>>): void };
  nowMs(): number;
}

/** How long a failed stop is left alone before the next try. In memory: it only spares noise. */
const RETRY_MS = 5 * 60_000;

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class WardenDoneCheck {
  private readonly pausedAt = new Map<string, number>();

  constructor(private readonly ports: DoneCheckPorts) {}

  /** One look. Total. */
  async look(): Promise<void> {
    try {
      const config = await this.ports.config();
      if (!config.enabled) return;
      const may: DoneMay = { ask: config.mayNudge, stop: config.mayKill };
      let memory = decodeMemory(await this.ports.memory.read());
      const fleet = await this.ports.fleet();
      const byId = new Map(fleet.map(session => [session.config.id, session]));
      const ids = new Set<string>(Object.keys(memory));
      for (const session of fleet) if (this.candidate(session)) ids.add(session.config.id);
      for (const id of ids) {
        try {
          memory = await this.one(id, byId.get(id), fleet, memory, may);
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
      session.config.mode === 'auto' &&
      session.config.label !== WARDEN_LABEL &&
      session.config.wardenLineage !== true &&
      !isTerminalStatus(session.state.status) &&
      session.state.turnState === 'your-turn' &&
      idleLongEnough(session.state.turnStateAt, this.ports.nowMs())
    );
  }

  private async put(memory: DoneMemory, id: string, episode: DoneEpisode | undefined): Promise<DoneMemory> {
    const { [id]: _gone, ...rest } = memory;
    const next = episode === undefined ? rest : { ...rest, [id]: episode };
    await this.ports.memory.write(encodeMemory(next));
    return next;
  }

  private async read(session: WardenSessionView | undefined, fleet: readonly WardenSessionView[]) {
    if (session === undefined || isTerminalStatus(session.state.status)) return undefined;
    return await this.ports.facts(session, fleet);
  }

  private async one(
    id: string,
    session: WardenSessionView | undefined,
    fleet: readonly WardenSessionView[],
    start: DoneMemory,
    may: DoneMay,
  ): Promise<DoneMemory> {
    let memory = start;
    const gone = session === undefined || isTerminalStatus(session.state.status);
    // A live ferret whose facts cannot be read is left exactly as it is.
    const ferret = gone ? undefined : await this.read(session, fleet);
    if (!gone && ferret === undefined) return memory;
    // An ended ferret is read for its launch and state only: the rule needs nothing else of it.
    const step = decideDone(ferret ?? this.endedView(id, session), memory[id], this.ports.nowMs(), may);
    if (step.do === 'none') return memory;
    if (step.do === 'forget') {
      this.pausedAt.delete(id);
      return await this.put(memory, id, undefined);
    }
    if (step.do === 'keep') return await this.put(memory, id, step.episode);
    if (step.do === 'tell') return await this.tell(memory, id, step.episode);
    if (this.paused(id)) return memory;
    if (step.do === 'ask') return await this.ask(memory, id, step.episode, session, fleet);
    return await this.stop(memory, id, step.episode, session, fleet);
  }

  /** The little the rule reads of a ferret that has ended or is gone: that it is stopped. */
  private endedView(id: string, session: WardenSessionView | undefined): DoneFerret | undefined {
    return session === undefined
      ? undefined
      : {
          sessionId: id,
          name: session.config.teammate ?? id,
          launch: '',
          state: 'stopped',
          mode: 'auto',
          reviewer: false,
          waiting: false,
          finished: false,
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

  /** Whether the same verdict still holds on a second, live read (the check made right before each side effect). */
  private async stillHolds(
    session: WardenSessionView | undefined,
    fleet: readonly WardenSessionView[],
    episode: DoneEpisode,
  ): Promise<boolean> {
    const live = await this.read(session, fleet).catch(() => undefined);
    if (live === undefined || live.launch !== episode.launch) return false;
    const verdict = doneVerdict(live, this.ports.nowMs());
    return 'suspect' in verdict && verdict.suspect.key === episode.key;
  }

  /** The question: written down first, checked live, then typed once. Only a DELIVERED one starts the ten minutes. */
  private async ask(
    start: DoneMemory,
    id: string,
    episode: DoneEpisode,
    session: WardenSessionView | undefined,
    fleet: readonly WardenSessionView[],
  ): Promise<DoneMemory> {
    let memory = await this.put(start, id, episode);
    if (!(await this.stillHolds(session, fleet, episode))) {
      this.ports.journal.record('fleet.warden_done_held', { sessionId: id, act: 'ask' });
      return await this.put(memory, id, undefined);
    }
    let delivered = false;
    let failed = false;
    try {
      delivered = (await this.ports.ask(id, DONE_ASK_MESSAGE)).delivered;
    } catch (error) {
      failed = true;
      await this.ports.record(this.act(id, 'nudge', 'failed', `The question did not take: ${reasonOf(error)}.`));
    }
    const at = this.ports.nowMs();
    memory = await this.put(memory, id, { ...episode, phase: delivered ? 'asked' : 'answered', at });
    if (delivered) await this.ports.record(this.act(id, 'nudge', 'done', `Asked "are you done?": ${episode.text}.`));
    else if (!failed)
      await this.ports.record(
        this.act(id, 'nudge', 'held', 'The question was not delivered, so no stop will follow it.'),
      );
    return memory;
  }

  /** The stop: written down first, checked live, then made; the lead is told once it landed. */
  private async stop(
    start: DoneMemory,
    id: string,
    episode: DoneEpisode,
    session: WardenSessionView | undefined,
    fleet: readonly WardenSessionView[],
  ): Promise<DoneMemory> {
    const stopping: DoneEpisode = { ...episode, phase: 'stopping', attempts: episode.attempts + 1 };
    let memory = await this.put(start, id, stopping);
    if (!(await this.stillHolds(session, fleet, episode))) {
      this.pausedAt.set(id, this.ports.nowMs());
      this.ports.journal.record('fleet.warden_done_held', { sessionId: id, act: 'stop' });
      // A review that no longer holds starts over; a question already asked stands.
      return await this.put(memory, id, episode.kind === 'review' ? undefined : { ...episode, phase: 'asked' });
    }
    try {
      await this.ports.stop(id, doneStopReason(episode));
    } catch (error) {
      this.pausedAt.set(id, this.ports.nowMs());
      await this.ports.record(this.act(id, 'stop', 'failed', `The stop did not take: ${reasonOf(error)}.`));
      return await this.put(memory, id, episode.kind === 'review' ? undefined : { ...stopping, phase: 'asked' });
    }
    this.ports.journal.record('fleet.warden_done_stopped', { sessionId: id, kind: episode.kind });
    await this.ports.record(this.act(id, 'stop', 'done', `Stopped: ${doneStopReason(episode)}.`));
    memory = await this.put(memory, id, { ...stopping, phase: 'stopped', at: this.ports.nowMs() });
    return await this.tell(memory, id, { ...stopping, phase: 'stopped' });
  }

  /** One word to the lead (or the owner's quiet notice when there is none); `told` is recorded once it is taken. */
  private async tell(memory: DoneMemory, id: string, episode: DoneEpisode): Promise<DoneMemory> {
    const outcome = await this.ports
      .lead({
        sessionId: id,
        causeKey: `finished:${episode.launch}:${episode.key}`,
        cause: { kind: 'finished', review: episode.kind === 'review', fact: episode.text },
      })
      .catch((): LeadOutcome => 'unsent');
    return outcome === 'unsent' ? memory : await this.put(memory, id, { ...episode, phase: 'told' });
  }
}
