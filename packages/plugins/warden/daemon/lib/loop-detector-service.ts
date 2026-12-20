/** Transcript loops use the existing ladder, with five NEW observed failures after each proven note. */
import type { LoopEpisode } from '../../contract/loop-state.ts';
import { parseStoredWardenConfig } from './config.ts';
import { WAIT_FIRST_MS } from './fix-ladder.ts';
import { INTERRUPT_ANSWER_MS } from './liveness.ts';
import type { LivenessTarget } from './liveness-monitor.ts';
import { LOOP_REPEATS, type LoopReading, type LoopExpectation, type ToolLoop } from './loop-detector.ts';
import { parseWardenRuntimeState, type WardenRuntimeState } from './state.ts';
import { recordWardenAction } from './record-action.ts';
import type { WardenStuckLadder } from './stuck-ladder.ts';
import type { WardenStateStore } from './sweep.ts';

export interface LoopTarget extends LivenessTarget {
  readonly turnStartedAt?: string;
}
export interface LoopDetectorPorts {
  readonly state: WardenStateStore;
  readonly ladder: Pick<WardenStuckLadder, 'run' | 'nudge'>;
  config(): Promise<unknown>;
  targets(): Promise<readonly LoopTarget[]>;
  protected(id: string): Promise<boolean>;
  read(target: LoopTarget, afterMs?: number, expected?: LoopExpectation): Promise<LoopReading>;
  noteProof(id: string, key: string): Promise<string | undefined>;
  mask(text: string): Promise<string>;
  nowMs(): number;
  monotonicMs(): number;
}
interface Observation {
  key: string;
  seen: Set<string>;
  count: number;
  elapsed: number;
  lastWall?: number;
  lastMono?: number;
  paused: boolean;
  fence: number;
}

export class WardenLoopDetector {
  private readonly blocked = new Set<string>();
  private readonly observations = new Map<string, Observation>();
  constructor(private readonly ports: LoopDetectorPorts) {}
  async tick(): Promise<void> {
    try {
      await this.look();
    } catch (error) {
      for (const id of this.observations.keys()) this.pause(id);
      throw error;
    }
  }
  private pause(id: string): void {
    this.blocked.add(id);
    const observation = this.observations.get(id);
    if (observation === undefined) return;
    observation.paused = true;
    observation.elapsed = 0;
    observation.lastWall = undefined;
    observation.lastMono = undefined;
  }
  private async look(): Promise<void> {
    const config = parseStoredWardenConfig(await this.ports.config()).config;
    if (!config.enabled || !config.mayActAlone.nudge) {
      for (const id of this.observations.keys()) this.pause(id);
      return;
    }
    for (const target of await this.ports.targets()) {
      const id = target.id,
        now = this.ports.nowMs();
      let state = parseWardenRuntimeState(await this.ports.state.read());
      const write = async (next: WardenRuntimeState) => {
        await this.ports.state.write(next);
        state = next;
      };
      const old = state.looping?.[id];
      // A logical new turn ends the episode even while the screen is held.
      if (old !== undefined && (old.turn !== target.turn || old.turnStartedAt !== target.turnStartedAt)) {
        await this.clear(state, id, write);
        continue;
      }
      const until = target.workingUntil === undefined ? undefined : Date.parse(target.workingUntil);
      if (
        target.mode !== 'auto' ||
        target.waiting ||
        target.turnState !== 'working' ||
        !['running', 'thinking', 'tool_running'].includes(target.status) ||
        !Number.isFinite(Date.parse(target.turnStartedAt ?? '')) ||
        (until !== undefined && (!Number.isFinite(until) || now < until)) ||
        (await this.ports.protected(id).catch(() => true))
      ) {
        this.pause(id);
        continue;
      }
      const settled = await this.ports.ladder.run([], config, state, write);
      state = settled.acts.reduce(recordWardenAction, settled.state);
      const nudged = state.ladderNudges?.[id],
        interrupted = state.interrupted?.[id];
      if (
        (nudged !== undefined && nudged.cause !== 'loop') ||
        (interrupted !== undefined && interrupted.cause !== 'loop')
      ) {
        this.pause(id);
        continue;
      }
      if (nudged !== undefined && nudged.launch !== `L${state.launches?.[id] ?? 0}` && interrupted === undefined) {
        await this.clear(state, id, write);
        continue;
      }
      const proofKey = interrupted?.messageSendId ?? nudged?.sendId;
      let proof = old?.proofSendId === proofKey ? old?.provenAt : undefined;
      if (proof === undefined && proofKey !== undefined)
        proof = await this.ports.noteProof(id, proofKey).catch(() => undefined);
      const resuming = this.blocked.delete(id);
      const after = Math.max(
        Date.parse(old?.afterAt ?? target.turnStartedAt!),
        Date.parse(proof ?? target.turnStartedAt!),
        resuming ? now : -Infinity,
      );
      const reading = await this.ports.read(
        target,
        old === undefined && !resuming ? undefined : after,
        old === undefined ? undefined : { call: old.call, error: old.error, sinceMs: Date.parse(old.at) },
      );
      if (
        reading.kind === 'clear' ||
        (old !== undefined &&
          reading.latest !== undefined &&
          (reading.latest.call !== old.call || reading.latest.error !== old.error))
      ) {
        if (old !== undefined) await this.clear(state, id, write);
        continue;
      }
      if (reading.kind === 'unknown' || (old !== undefined && !reading.trace?.includes(old.cursor))) {
        this.pause(id);
        continue;
      }
      if (old === undefined && (reading.kind !== 'loop' || reading.latest === undefined)) continue;
      if (nudged?.told === true || interrupted?.told === true) continue;
      const found = reading.latest;
      const episode: LoopEpisode =
        old === undefined
          ? {
              at: new Date(now).toISOString(),
              cursor: found!.lastCallId,
              turn: target.turn,
              turnStartedAt: target.turnStartedAt!,
              afterAt: new Date(now).toISOString(),
              call: found!.call,
              error: found!.error,
              tool: found!.tool,
              message: await this.ports.mask(loopMessage(found!)),
              owed: 'nudge',
            }
          : {
              ...old,
              cursor: reading.trace!.at(-1) ?? old.cursor,
              ...(proof === undefined ? {} : { provenAt: proof, proofSendId: proofKey }),
            };
      // A refused rung must still earn a valid observation window after any hold or unreadable period.
      // Only a nudge replays its durable send; Escape/restart/stop intents are already owned by the ladder.
      let owed: LoopEpisode['owed'] = episode.owed === 'nudge' ? 'nudge' : undefined;
      if (owed === undefined) {
        // A saved key intent is already spent; the ladder owes its lead a word, never another Escape.
        if (interrupted?.phase === 'intended') owed = 'interrupt';
        else if (interrupted !== undefined && interrupted.phase !== 'pressed') continue;
        else if (nudged?.phase !== 'sent' && interrupted === undefined) owed = 'nudge';
        else {
          const phase = `${episode.at}:${interrupted?.pressedAt ?? nudged?.at}:${proofKey}`;
          let observed = this.observations.get(id);
          if (observed?.key !== phase) {
            observed = { key: phase, seen: new Set(), count: 0, elapsed: 0, paused: false, fence: after };
            this.observations.set(id, observed);
          }
          if (observed.paused) {
            observed.fence = now;
            observed.paused = false;
          }
          const mono = this.ports.monotonicMs();
          const dt = observed.lastMono === undefined ? 0 : mono - observed.lastMono;
          const dw = observed.lastWall === undefined ? 0 : now - observed.lastWall;
          if (dt < 0 || dt >= 60000 || Math.abs(dw - dt) >= 30000 || !Number.isFinite(mono)) {
            this.pause(id);
          } else if (proof !== undefined && found !== undefined) {
            observed.elapsed += dt;
            for (const call of found.calls) {
              if (call.atMs <= Math.max(after, observed.fence) || observed.seen.has(call.id)) continue;
              observed.seen.add(call.id);
              observed.count = Math.min(LOOP_REPEATS, observed.count + 1);
            }
            // Keep a bounded overlap. Missing continuity freezes rather than guessing across the tail.
            observed.seen = new Set([...observed.seen].filter(key => reading.trace!.includes(key)));
            const minimum = interrupted === undefined ? WAIT_FIRST_MS : INTERRUPT_ANSWER_MS;
            if (observed.count >= LOOP_REPEATS && observed.elapsed >= minimum)
              owed = interrupted === undefined ? 'interrupt' : 'unanswered';
          } else {
            observed.elapsed = 0;
          }
          observed.lastMono = mono;
          observed.lastWall = now;
        }
      }
      state = {
        ...state,
        looping: { ...state.looping, [id]: { ...episode, ...(owed === undefined ? {} : { owed }) } },
      };
      await write(state);
      if (owed === undefined) continue;
      let complete: boolean;
      if (owed === 'nudge') {
        const pass = await this.ports.ladder.nudge(id, state, write, episode.message, 'loop');
        state = pass.act === undefined ? pass.state : recordWardenAction(pass.state, pass.act);
        complete = pass.receipt?.sendId !== undefined || state.ladderNudges?.[id]?.told === true;
      } else {
        const pass = await this.ports.ladder.run([{ sessionId: id, kind: owed, cause: 'loop' }], config, state, write);
        state = pass.acts.reduce(recordWardenAction, pass.state);
        complete = pass.acts.some(act => act.outcome === 'done') || state.interrupted?.[id]?.told === true;
      }
      if (complete) {
        const { owed: _owed, ...done } = episode;
        state = { ...state, looping: { ...state.looping, [id]: { ...done, afterAt: new Date(now).toISOString() } } };
        this.observations.delete(id);
      }
      await write(state);
    }
  }
  private async clear(
    state: WardenRuntimeState,
    id: string,
    write: (state: WardenRuntimeState) => Promise<void>,
  ): Promise<void> {
    const config = parseStoredWardenConfig(await this.ports.config()).config;
    const pass = await this.ports.ladder.run(
      [{ sessionId: id, kind: 'answered', cause: 'loop' }],
      config,
      state,
      write,
    );
    const { [id]: _cleared, ...rest } = pass.state.looping ?? {};
    await write({ ...pass.state, looping: rest });
    this.observations.delete(id);
    this.blocked.delete(id);
  }
}
function loopMessage(loop: ToolLoop): string {
  return `Loop check: five consecutive calls to ${JSON.stringify(loop.tool)} repeated ${loop.call} with the same error ${JSON.stringify(loop.error)}. Stop repeating this command and try a different approach.`;
}
