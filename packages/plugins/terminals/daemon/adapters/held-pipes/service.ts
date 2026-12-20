import type { Clock, FerretId, SpawnPort } from '@ferretry/kernel/contract';
import { err, milliseconds, ok, type Result } from '@ferretry/std';
import {
  HELD_PIPE_LIMITS,
  type HeldPipe,
  type HeldPipeLimits,
  type HeldPipeLaunch,
  type HeldPipeRefusal,
  type HeldPipesApi,
} from '../../../contract/held-pipes.ts';
import { heldSessionName, HELD_FILES, launchLine } from '../../lib/held-pipes/launch-line.ts';
import { hasSessionArguments, killSessionArguments, newSessionArguments } from '../../lib/tmux/commands.ts';
import type { TmuxCommandPort } from '../../lib/tmux/contracts.ts';
import type { HeldFiles } from './files.ts';
import { HeldChild, type ProcessProof } from './held-child.ts';

/** How often the shell's pid file is looked for while a child starts. */
const START_STEP_MS = 25;

/**
 * PANE-HELD PIPES (FT-15). A child runs in a tmux pane of its own, on a named pipe it holds, so it outlives this daemon; a later
 * daemon finds it again by its folder and follows its output from the offset the caller kept. The tmux server is in a scope of its
 * own (FT-15a), so stopping the daemon's unit does not stop the pane.
 *
 * Declared gap (docs/security/held-pipes-same-user.md): the folder is the owner's alone (0700), which keeps out other users, not
 * other processes of the same user, the ferret's own tools included.
 */
export class HeldPipes implements HeldPipesApi {
  constructor(
    private readonly spawn: SpawnPort,
    private readonly clock: Clock,
    private readonly tmux: TmuxCommandPort,
    private readonly files: HeldFiles,
    private readonly proof: ProcessProof,
    readonly supported: boolean,
    private readonly limits: HeldPipeLimits = HELD_PIPE_LIMITS,
  ) {}

  async launch(launch: HeldPipeLaunch): Promise<Result<HeldPipe, HeldPipeRefusal>> {
    const { ferret } = launch;
    if (!this.supported) return err('unsupported');
    if (await this.alive(ferret)) return err('already-running');
    await this.#endPane(ferret);
    const folder = await this.files.reset(ferret);
    if (!folder.ok) return err(folder.error);
    const session = heldSessionName(ferret);
    const started = await this.tmux
      .execute(
        newSessionArguments({
          session,
          cwd: launch.cwd,
          command: ['sh', '-c', launchLine(folder.value, launch.command)],
        }),
      )
      .catch(() => undefined);
    if (started === undefined || started.code !== 0) return err('no-tmux');
    const pid = await this.#pidOf(ferret);
    if (pid === undefined) {
      await this.#endPane(ferret);
      return err('not-started');
    }
    const start = await this.proof.startOf(pid);
    if (start !== undefined) await this.files.writeNumber(ferret, HELD_FILES.start, start);
    return ok(this.#child(ferret, pid, start, 0, true));
  }

  async reattach(ferret: FerretId, offset: number): Promise<HeldPipe | undefined> {
    const pid = await this.files.number(ferret, HELD_FILES.pid);
    if (pid === undefined || !(await this.files.hasPipe(ferret))) return undefined;
    const start = await this.files.number(ferret, HELD_FILES.start);
    const exit = await this.files.number(ferret, HELD_FILES.exit);
    const live = exit === undefined && start !== undefined && (await this.proof.startOf(pid)) === start;
    return this.#child(ferret, pid, start, offset, live);
  }

  async alive(ferret: FerretId): Promise<boolean> {
    const pid = await this.files.number(ferret, HELD_FILES.pid);
    if (pid === undefined || (await this.files.number(ferret, HELD_FILES.exit)) !== undefined) return false;
    const start = await this.files.number(ferret, HELD_FILES.start);
    return start !== undefined && (await this.proof.startOf(pid)) === start;
  }

  #child(ferret: FerretId, pid: number, start: number | undefined, offset: number, live: boolean): HeldChild {
    return new HeldChild(
      {
        spawn: this.spawn,
        clock: this.clock,
        files: this.files,
        proof: this.proof,
        limits: this.limits,
        paneAlive: async () => await this.#paneAlive(ferret),
        endPane: () => this.#endPane(ferret),
      },
      ferret,
      pid,
      start,
      offset,
      live,
    );
  }

  /** The pid the pane's shell wrote, waited for a bounded time. */
  async #pidOf(ferret: FerretId): Promise<number | undefined> {
    for (let waited = 0; waited < this.limits.startDeadlineMs; waited += START_STEP_MS) {
      const pid = await this.files.number(ferret, HELD_FILES.pid);
      if (pid !== undefined) return pid;
      await this.clock.sleep(milliseconds(START_STEP_MS));
    }
    return undefined;
  }

  async #paneAlive(ferret: FerretId): Promise<boolean> {
    const asked = await this.tmux.execute(hasSessionArguments(heldSessionName(ferret))).catch(() => undefined);
    return asked?.code === 0;
  }

  /** Ends the pane's session. Total: a tmux that cannot run has no pane to end. */
  async #endPane(ferret: FerretId): Promise<void> {
    await this.tmux.execute(killSessionArguments(heldSessionName(ferret))).catch(() => undefined);
  }
}
