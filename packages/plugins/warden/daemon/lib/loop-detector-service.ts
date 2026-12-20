/** Transcript loops advance the shared ladder only on five NEW failures after its proven note or latest act. */
import type { LoopEpisode } from '../../contract/loop-state.ts';
import { parseStoredWardenConfig } from './config.ts';
import { waitAfterTries } from './fix-ladder.ts';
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
type Write = (state: WardenRuntimeState) => Promise<void>;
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
    const targets = await this.ports.targets();
    for (const target of targets) {
      const id = target.id,
        now = this.ports.nowMs();
      let state = parseWardenRuntimeState(await this.ports.state.read());
      const write: Write = async next => {
        await this.ports.state.write(next);
        state = next;
      };
      const old = state.toolLoops?.[id];
      // A logical new turn ends the episode even while the screen is held.
      if (old !== undefined && (old.turn !== target.turn || old.turnStartedAt !== target.turnStartedAt)) {
        await this.clear(state, id, write);
        continue;
      }
      // Read breaks BEFORE settling a saved action. A success or different call ends every rung immediately.
      const reading = await this.ports.read(
        target,
        undefined,
        old === undefined ? undefined : { call: old.call, error: old.error, cursor: old.cursor },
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
      if (
        target.launch === undefined ||
        reading.kind === 'unknown' ||
        (old !== undefined && !reading.trace?.includes(old.cursor))
      ) {
        this.pause(id);
        continue;
      }
      if (old === undefined && (reading.kind !== 'loop' || reading.latest === undefined)) continue;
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
      const before = state.recoveryEpisodes?.[id] ?? state.recoveryNotes?.[id];
      const settled = await this.ports.ladder.run([], config, state, write);
      state = settled.acts.reduce(recordWardenAction, settled.state);
      if (settled.acts.length > 0) await write(state);
      const note = state.recoveryNotes?.[id],
        episode = state.recoveryEpisodes?.[id];
      if (before !== undefined && (episode ?? note) === undefined && old !== undefined) {
        // A fresh launch/recovery ended the shared episode. Never nudge its stale pre-resume snapshot.
        await this.drop(state, id, write);
        continue;
      }
      if ((note !== undefined && note.cause !== 'loop') || (episode !== undefined && episode.cause !== 'loop')) {
        this.pause(id);
        continue;
      }
      const found = reading.latest;
      const context: LoopEpisode =
        old === undefined
          ? {
              at: new Date(now).toISOString(),
              cursor: found!.lastCallId,
              turn: target.turn,
              turnStartedAt: target.turnStartedAt!,
              call: found!.call,
              error: found!.error,
              tool: found!.tool,
              message: await this.ports.mask(loopMessage(found!)),
            }
          : { ...old, cursor: reading.trace!.at(-1) ?? old.cursor };
      await write({ ...state, toolLoops: { ...state.toolLoops, [id]: context } });
      // The canonical row owns its lead debt and resting state. Late proof never wakes a told episode.
      if (note?.told || note?.leadOwed || note?.closed || episode?.told || episode?.leadOwed || episode?.closed)
        continue;
      if (note === undefined || note.tries === 0) {
        const pass = await this.ports.ladder.nudge(id, state, write, context.message, 'loop', target.launch);
        state = pass.act === undefined ? pass.state : recordWardenAction(pass.state, pass.act);
        await write(state);
        continue;
      }
      // A receipt alone is not proof. The shared note is proven only by Mailbox transcript evidence.
      if (note.provenAt === undefined || (episode !== undefined && episode.phase !== 'pressed')) continue;
      const after = Math.max(
        Date.parse(note.provenAt),
        Date.parse(episode?.lastActAt ?? episode?.pressedAt ?? note.lastAt),
      );
      const phase = `${context.at}:${after}:${episode?.phase ?? 'note'}`;
      let observed = this.observations.get(id);
      if (observed?.key !== phase) {
        observed = { key: phase, seen: new Set(), count: 0, elapsed: 0, paused: false, fence: after };
        this.observations.set(id, observed);
      }
      if (this.blocked.delete(id) || observed.paused) {
        observed.fence = now;
        observed.paused = false;
      }
      const mono = this.ports.monotonicMs(),
        dt = observed.lastMono === undefined ? 0 : mono - observed.lastMono,
        dw = observed.lastWall === undefined ? 0 : now - observed.lastWall;
      if (dt < 0 || dt >= 60000 || Math.abs(dw - dt) >= 30000 || !Number.isFinite(mono)) {
        this.pause(id);
        continue;
      }
      if (found !== undefined) {
        observed.elapsed += dt;
        for (const call of found.calls) {
          if (call.atMs <= Math.max(after, observed.fence) || observed.seen.has(call.id)) continue;
          observed.seen.add(call.id);
          observed.count = Math.min(LOOP_REPEATS, observed.count + 1);
        }
        observed.seen = new Set([...observed.seen].filter(key => reading.trace!.includes(key)));
        const minimum = episode === undefined ? waitAfterTries(1) : INTERRUPT_ANSWER_MS;
        if (observed.count >= LOOP_REPEATS && observed.elapsed >= minimum) {
          const pass = await this.ports.ladder.run(
            [{ sessionId: id, kind: episode === undefined ? 'interrupt' : 'unanswered', launch: target.launch }],
            config,
            state,
            write,
          );
          state = pass.acts.reduce(recordWardenAction, pass.state);
          await write(state);
          if (pass.acts.some(act => act.outcome === 'done')) this.observations.delete(id);
          if ((state.recoveryEpisodes?.[id] ?? state.recoveryNotes?.[id]) === undefined)
            await this.drop(state, id, write);
        }
      } else {
        // A still-running repeat supplies no quiet observation time, including the interval before it finishes.
        observed.elapsed = 0;
        observed.lastMono = undefined;
        observed.lastWall = undefined;
        continue;
      }
      observed.lastMono = mono;
      observed.lastWall = now;
    }
    const present = new Set(targets.map(target => target.id));
    const latest = parseWardenRuntimeState(await this.ports.state.read());
    const loops = Object.fromEntries(Object.entries(latest.toolLoops ?? {}).filter(([id]) => present.has(id)));
    if (Object.keys(loops).length !== Object.keys(latest.toolLoops ?? {}).length)
      await this.ports.state.write({ ...latest, toolLoops: loops });
    for (const id of new Set([...this.observations.keys(), ...this.blocked])) {
      if (present.has(id)) continue;
      this.observations.delete(id);
      this.blocked.delete(id);
    }
  }
  private async drop(state: WardenRuntimeState, id: string, write: Write): Promise<void> {
    const { [id]: _cleared, ...rest } = state.toolLoops ?? {};
    await write({ ...state, toolLoops: rest });
    this.observations.delete(id);
    this.blocked.delete(id);
  }
  private async clear(state: WardenRuntimeState, id: string, write: Write): Promise<void> {
    const current = state.recoveryEpisodes?.[id] ?? state.recoveryNotes?.[id];
    if (current !== undefined && current.cause !== 'loop') return await this.drop(state, id, write);
    const config = parseStoredWardenConfig(await this.ports.config()).config;
    const pass = await this.ports.ladder.run([{ sessionId: id, kind: 'answered' }], config, state, write);
    const closed = await this.ports.ladder.run([], config, pass.state, write);
    await this.drop([...pass.acts, ...closed.acts].reduce(recordWardenAction, closed.state), id, write);
  }
}
function loopMessage(loop: ToolLoop): string {
  return `Loop check: five consecutive calls to ${JSON.stringify(loop.tool)} repeated ${loop.call} with the same error ${JSON.stringify(loop.errorText)}. Stop repeating this command and try a different approach.`;
}
