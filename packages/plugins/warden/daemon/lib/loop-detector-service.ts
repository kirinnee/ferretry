/**
 * Notification only: this module has no terminal, stop, restart or recovery-ladder port.
 *
 * Declared gaps:
 * - Codex: only the exact shell output shape (`Process exited with code N`) is a failure; a call kind that writes no output (image generation) leaves the turn unread; the old JSON-wrapped output is not read.
 * - Declared polling is not built: a deliberate poll that fails the same way 5 times gets one word.
 * - A user message re-words a resumed episode.
 * - Masking merges inputs that differ only by a secret.
 * - A narrow stale-generation race gives at most one extra word.
 */
import { createHash } from 'node:crypto';
import { byRecordedHarness, isRecordedHarness } from '@ferretry/core-ferrets/contract';
import type { LoopNote } from '../../contract/loop-state.ts';
import { parseStoredWardenConfig } from './config.ts';
import type { LivenessTarget } from './liveness-monitor.ts';
import type { LoopStyle, LoopReading } from './loop-detector.ts';
import type { TellLead } from './lead-teller.ts';
import { parseWardenRuntimeState } from './state.ts';
import type { WardenStateStore } from './sweep.ts';

interface LoopTarget extends LivenessTarget {
  readonly turnStartedAt?: string;
  readonly turnId?: string;
  readonly harness?: string;
}
export interface LoopDetectorPorts {
  readonly state: WardenStateStore;
  config(): Promise<unknown>;
  targets(): Promise<readonly LoopTarget[]>;
  protected(id: string): Promise<boolean>;
  same(target: LoopTarget): Promise<boolean>;
  read(target: LoopTarget, previous?: LoopNote): Promise<LoopReading>;
  readonly lead: TellLead;
  nowMs(): number;
}
export class WardenLoopDetector {
  constructor(private readonly ports: LoopDetectorPorts) {}
  async tick(): Promise<void> {
    if (!parseStoredWardenConfig(await this.ports.config()).config.enabled) return;
    const targets = await this.ports.targets();
    const state = parseWardenRuntimeState(await this.ports.state.read());
    const notes = { ...state.loopNotes };
    const seen = new Set<string>();
    for (const target of targets) {
      const id = target.id;
      if (seen.has(id)) continue;
      seen.add(id);
      const generation = state.launches?.[id];
      const until = target.workingUntil === undefined ? undefined : Date.parse(target.workingUntil);
      if (
        loopStyle(target.harness) === undefined ||
        generation === undefined ||
        target.launch === undefined ||
        target.turnId === undefined ||
        target.turnId.length === 0 ||
        target.turnId.length > 256 ||
        target.mode !== 'auto' ||
        target.waiting ||
        target.turnState !== 'working' ||
        !['running', 'thinking', 'tool_running'].includes(target.status) ||
        !Number.isFinite(Date.parse(target.turnStartedAt ?? '')) ||
        (until !== undefined && (!Number.isFinite(until) || this.ports.nowMs() < until)) ||
        (await this.ports.protected(id).catch(() => true))
      )
        continue;
      const saved = notes[id];
      const old = saved?.generation === generation && saved.turnId === target.turnId ? saved : undefined;
      const reading = await this.ports.read(target, old);
      if (
        reading.kind === 'unknown' ||
        !(await this.ports.same(target).catch(() => false)) ||
        (await this.ports.protected(id).catch(() => true))
      )
        continue;
      if (reading.kind === 'clear') {
        delete notes[id];
        continue;
      }
      const evidence = reading.latest;
      const continuing = reading.continued && old !== undefined;
      const key = continuing
        ? old.key
        : createHash('sha256')
            .update(JSON.stringify([generation, evidence.firstId, evidence.firstCallId]))
            .digest('hex');
      let note: LoopNote = continuing
        ? { ...old, cursor: evidence.cursor, count: old.count + reading.added }
        : { ...evidence, key, generation, turnId: target.turnId, told: false };
      if (!note.told) {
        const outcome = await this.ports.lead({
          sessionId: id,
          causeKey: `tool-loop:${key}`,
          cause: { kind: 'tool_loop', episode: key, step: note.step, count: note.count, since: note.since },
        });
        note = { ...note, told: outcome !== 'unsent' };
      }
      notes[id] = note;
    }
    for (const id of Object.keys(notes)) if (!seen.has(id)) delete notes[id];
    if (JSON.stringify(notes) !== JSON.stringify(state.loopNotes ?? {}))
      await this.ports.state.write({ ...state, loopNotes: notes });
  }
}

/** The loop detector reads Claude and Codex transcripts; any other or unknown harness is left alone. */
export function loopStyle(harness: string | undefined): LoopStyle | undefined {
  return harness !== undefined && isRecordedHarness(harness)
    ? byRecordedHarness(harness, { claude: (): LoopStyle => 'flagged', codex: (): LoopStyle => 'shell-text' })
    : undefined;
}
