import type { FerretId } from '@ferretry/kernel/contract';
import { err, ok, type Result } from '@ferretry/std';
import type { PlacementApi, VoicePlace, VoiceRoom } from '../../../contract/index.ts';
import { failureText } from '../../lib/cgroups/index.ts';

/** What the placement asks of the ferret limits: the planner's own `command` (the argv a ferret's child must exec). */
export interface LimitsLaunch {
  command(ferret: string, command: readonly string[]): Promise<readonly string[]>;
  /** The voice host's place ({@link PlacementApi.voice}). */
  voice(): Promise<VoicePlace>;
  /** The room voice has now ({@link PlacementApi.voiceRoom}). */
  voiceRoom(hostPid?: number): Promise<VoiceRoom>;
}

/** The one ending of a ferret (the window runner's own), for an agent that has no window. */
export interface AgentEnds {
  agentBegan(ferret: string, pid: number, command: readonly string[] | undefined): Promise<void>;
  endWithAgent(ferret: string, endAgent: () => Promise<void>): Promise<void>;
  noteStarted(ferret: string): Promise<void>;
}

/**
 * Terminals' PLACEMENT port over the ferret limits (docs/ferret-limits.md): the SAME planner that wraps a ferret's tmux pane answers
 * for any other child of that ferret (an ACP agent), so one rule decides where a ferret's processes run: its own memory-capped slice
 * on Linux, a lowered priority on macOS, and nothing at all when limits are off or the ferret is exempt.
 *
 * The planner THROWS only when the owner wrote `enabled: true` and the host cannot honour it, and that is the one refusal this
 * returns, as a result: the caller must not start the child.
 */
export class LimitsPlacement implements PlacementApi {
  constructor(
    private readonly limits: LimitsLaunch,
    private readonly ends: AgentEnds,
  ) {}

  async began(ferret: FerretId, agent: { readonly pid: number; readonly command?: readonly string[] }): Promise<void> {
    await this.ends.agentBegan(ferret, agent.pid, agent.command);
  }

  async end(ferret: FerretId, endAgent: () => Promise<void>): Promise<void> {
    await this.ends.endWithAgent(ferret, endAgent);
  }

  async noteStarted(ferret: FerretId): Promise<void> {
    await this.ends.noteStarted(ferret);
  }

  async voice(): Promise<Result<VoicePlace, string>> {
    try {
      return ok(await this.limits.voice());
    } catch (error) {
      return err(failureText(error));
    }
  }

  async voiceRoom(hostPid?: number): Promise<VoiceRoom> {
    return await this.limits.voiceRoom(hostPid);
  }

  async place(ferret: FerretId, command: readonly string[]): Promise<Result<readonly string[], string>> {
    try {
      return ok(await this.limits.command(ferret, command));
    } catch (error) {
      return err(failureText(error));
    }
  }
}
