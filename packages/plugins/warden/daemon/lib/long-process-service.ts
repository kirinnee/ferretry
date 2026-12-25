/**
 * The long-process look, remembered per ferret between liveness ticks (`long-process.ts` judges; this remembers and tells).
 *
 * One call per tick per ferret with a running tool command. The facts all ride on the sample the tick already took (screen, tree
 * processor time, program name), so a look costs nothing extra. It answers one question for the monitor: does the command
 * look like real work right now (`true`: no nudge yet)? A command two looks agree is a loop or dead is told to its lead, once, with
 * the facts. Nothing here ends a program.
 */
import type { LivenessSample } from './liveness.ts';
import { type LongState, stepLongProcess } from './long-process.ts';

export interface LongProcessTell {
  readonly sessionId: string;
  /** The owner drives this ferret: the line is only told, one sentence, no key. */
  readonly driven: boolean;
  readonly sentence: string;
  /** Stable per command and verdict: the same one again is the same line. */
  readonly sendId: string;
}

export interface LongProcessPorts {
  /** Tell the lead (or say it in one line for a driven ferret). Resolves true when the line was taken; false/throw: tried again at the next look. */
  tell(input: LongProcessTell): Promise<boolean>;
  warn?(what: string, detail: Record<string, unknown>): void;
}

export class LongProcessService {
  private readonly states = new Map<string, LongState>();

  constructor(private readonly ports: LongProcessPorts) {}

  /** One tick for one ferret; returns true while the command looks like real work. Never throws. */
  async look(
    target: { readonly id: string; readonly mode?: string },
    sample: Pick<LivenessSample, 'subprocessKey' | 'pane' | 'treeCpuMs' | 'subprocessName'>,
    nowMs: number,
    declared: boolean,
  ): Promise<boolean> {
    const key = sample.subprocessKey;
    if (key === undefined) {
      this.states.delete(target.id);
      return false;
    }
    try {
      const step = stepLongProcess({
        state: this.states.get(target.id),
        key,
        nowMs,
        facts: {
          ...(sample.treeCpuMs === undefined ? {} : { cpuSeconds: sample.treeCpuMs / 1000 }),
          ...(sample.pane === undefined ? {} : { screen: sample.pane }),
        },
        declared,
        ...(sample.subprocessName === undefined ? {} : { argv: sample.subprocessName }),
      });
      if (step.kind !== 'sure') {
        this.states.set(target.id, step.state);
        return step.hold;
      }
      const told = await this.ports
        .tell({
          sessionId: target.id,
          driven: target.mode === 'interactive',
          sentence: step.sentence,
          sendId: `long-process:${target.id}:${key}:${step.reading}`,
        })
        .catch(() => false);
      // A line that was not taken is tried again at the next look: the command is not marked told.
      const { told: _unsent, ...open } = step.state;
      this.states.set(target.id, told ? step.state : open);
      return false;
    } catch (error) {
      this.ports.warn?.('warden: the long-process look failed', { ferret: target.id, error: String(error) });
      return false;
    }
  }

  forget(id: string): void {
    this.states.delete(id);
  }
}
