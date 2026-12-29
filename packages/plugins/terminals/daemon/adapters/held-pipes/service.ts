import { randomBytes } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import type { Clock, FerretId } from '@ferretry/kernel/contract';
import { err, milliseconds, ok, type Result } from '@ferretry/std';
import {
  HELD_PIPE_FORMAT,
  HELD_PIPE_LIMITS,
  type HeldOtherFormat,
  type HeldPipe,
  type HeldPipeLaunch,
  type HeldPipeLimits,
  type HeldPipeRefusal,
  type HeldPipesApi,
  type HeldReattached,
} from '../../../contract/held-pipes.ts';
import {
  HELD_FILES,
  HELD_TOOLS,
  type HeldTools,
  heldSessionName,
  runScript,
} from '../../lib/held-pipes/launch-line.ts';
import { killPaneArguments } from '../../lib/tmux/commands.ts';
import type { TmuxCommandPort } from '../../lib/tmux/contracts.ts';
import { isTmuxServerAbsent } from '../../lib/tmux/server-absent.ts';
import { signalGroup } from '../host/fs.ts';
import { isServerEmpty } from '../tmux/tmux-runner.ts';
import { ENVIRONMENT_NAME, type ServerLauncher } from '../tmux/server-launch.ts';
import type { HeldFiles } from './files.ts';
import { HeldChild, type ProcessProof } from './held-child.ts';
import { loadPunchHole, type PunchHole } from './punch-hole.ts';
import { endGeneration } from './stop-generation.ts';
import { HeldWriter } from './writer.ts';

export interface HeldPipesDeps {
  readonly clock: Clock;
  readonly tmux: TmuxCommandPort;
  /** The daemon's ONE launcher with its ONE queue, shared with the tmux runner. */
  readonly launcher: ServerLauncher;
  readonly files: HeldFiles;
  readonly proof: ProcessProof;
  readonly supported: boolean;
  readonly limits?: HeldPipeLimits;
  /** Where the agent's program is on the daemon's PATH. Absent: it must be a path. */
  readonly which?: (program: string) => Promise<string | undefined>;
  /** Where the holder's helper programs are (sh, setsid, sleep, du, stat, mv, rm). Absent: asked of `which`, and then the bare name. */
  readonly tool?: (program: string) => Promise<string | undefined>;
  /** Absent: `fallocate(2)` through bun:ffi, loaded on first use. */
  readonly punch?: PunchHole;
  /** Absent: the real signal to a process group. A test stands in its own. */
  readonly signals?: (leader: number, signal: 'SIGTERM' | 'SIGKILL') => void;
}

/** One lifecycle queue per ferret, covering the check, generation creation, launch and all handle signals. */
export class HeldPipes implements HeldPipesApi {
  readonly #queues = new Map<string, Promise<unknown>>();
  readonly #limits: HeldPipeLimits;
  readonly supported: boolean;
  #punch: PunchHole | undefined;
  #puncher(): PunchHole {
    this.#punch ??= loadPunchHole();
    return this.#punch;
  }
  constructor(private readonly deps: HeldPipesDeps) {
    this.#limits = deps.limits ?? HELD_PIPE_LIMITS;
    this.supported = deps.supported;
    this.#punch = deps.punch;
  }

  #serial<T>(ferret: FerretId, work: () => Promise<T>): Promise<T> {
    const before = this.#queues.get(ferret) ?? Promise.resolve();
    const task = before.catch(() => undefined).then(work);
    this.#queues.set(ferret, task);
    void task
      .finally(() => {
        if (this.#queues.get(ferret) === task) this.#queues.delete(ferret);
      })
      .catch(() => undefined);
    return task;
  }
  launch(launch: HeldPipeLaunch): Promise<Result<HeldPipe, HeldPipeRefusal>> {
    return this.#serial(launch.ferret, () => this.#launch(launch));
  }
  async #tools(): Promise<HeldTools | undefined> {
    const found: Record<string, string> = {};
    for (const tool of HELD_TOOLS) {
      const find = this.deps.tool ?? this.deps.which;
      const path = find === undefined ? tool : await find(tool);
      if (path === undefined) return undefined;
      found[tool] = path;
    }
    return found as HeldTools;
  }
  async #launch(launch: HeldPipeLaunch): Promise<Result<HeldPipe, HeldPipeRefusal>> {
    const { files, clock } = this.deps;
    if (!this.supported) return err('unsupported');
    if (await this.#blocksLaunch(launch.ferret)) return err('already-running');
    const command = launch.command[0];
    const program = command.includes('/')
      ? isAbsolute(command)
        ? command
        : resolve(launch.cwd, command)
      : await this.deps.which?.(command);
    if (program === undefined) return err('not-started');
    const tools = await this.#tools();
    if (tools === undefined) return err('unsupported');
    const names = launch.env.names;
    if (!names.every(name => ENVIRONMENT_NAME.test(name))) return err('not-started');
    const generation = randomBytes(12).toString('hex');
    const name = `${launch.ferret}/${generation}`;
    const folder = await files.create(launch.ferret, generation);
    if (!folder.ok) return err(folder.error);
    // Whether this disk can give erased bytes back, found out HERE, in the folder the output will live in. If it cannot, the agent
    // is not started: its raw output could never be removed, so the caller runs it the old way.
    if (!(await files.canErase(name, this.#puncher()))) return err('no-erase');
    try {
      await files.writeRun(
        name,
        runScript({
          generation,
          work: launch.cwd,
          argv: [program, ...launch.command.slice(1)],
          tools,
          limits: this.#limits,
        }),
      );
    } catch {
      return err('no-folder');
    }
    const session = this.#session(launch.ferret, generation);
    const started = await this.deps.launcher
      .launch({
        ferret: launch.ferret,
        session,
        cwd: launch.cwd,
        startDirectory: folder.value,
        command: [tools.sh, './run'],
        env: launch.env,
        names,
        // Nobody opens a terminal in a held session, so EVERY name of the launch leaves it once the pane has copied them.
        scrub: names,
      })
      .catch(() => undefined);
    if (started?.ok !== true) {
      await files.removeRun(name);
      if ((await this.#sessionState(launch.ferret, generation)) !== 'present') return err('no-tmux');
    }
    for (let waited = 0; waited < this.#limits.startDeadlineMs; waited += 25) {
      const pid = await files.number(name, HELD_FILES.pid);
      const start = await files.number(name, HELD_FILES.start);
      const pane = await files.pane(name, generation);
      if (pid !== undefined && start !== undefined && pane !== undefined) {
        const child = await this.#child(launch.ferret, generation, pid, start, pane, 0, false);
        return child === undefined ? err('not-started') : ok(child);
      }
      await clock.sleep(milliseconds(25));
    }
    // Slow is not the same as not started: the agent may still come up beside whatever the caller does next. "Not started" is answered
    // only when the agent is PROVED gone (or never was, with its pane proved absent); otherwise it stays, and nothing else starts.
    // The pane's own id may not be written yet (a start that is this slow): then the session, whose name only this generation has, ends.
    const paneId = await this.#pane(launch.ferret, generation);
    if (paneId === undefined) {
      await this.deps.tmux.execute(['kill-session', '-t', `=${session}`]).catch(() => undefined);
    } else {
      await this.#endPane(launch.ferret, generation, paneId);
    }
    const known = async () => ({
      pid: await files.number(name, HELD_FILES.pid),
      start: await files.number(name, HELD_FILES.start),
    });
    const absent = async () => (await this.#sessionState(launch.ferret, generation)) === 'absent';
    const gone = await endGeneration({
      clock,
      limits: this.#limits,
      gone: async () => {
        const { pid, start } = await known();
        return pid !== undefined && start !== undefined ? await this.deps.proof.gone(pid, start) : await absent();
      },
      paneAbsent: absent,
      endLeader: async () => {
        const { pid, start } = await known();
        if (pid !== undefined && start !== undefined) await this.#endLeader(pid, start);
      },
    });
    await files.removeRun(name);
    return err(gone ? 'not-started' : 'already-running');
  }

  reattach(
    ferret: FerretId,
    at: Parameters<HeldPipesApi['reattach']>[1],
  ): Promise<Result<HeldReattached | undefined, 'unreadable'>> {
    const offset = at === 'start' ? 0 : at.offset;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError('invalid held-pipe offset');
    return this.#serial(ferret, async () => {
      const { files, proof } = this.deps;
      const generation = await files.current(ferret);
      if (generation === undefined || (at !== 'start' && generation !== at.generation)) return ok(undefined);
      const name = `${ferret}/${generation}`;
      const pid = await files.number(name, HELD_FILES.pid);
      const start = await files.number(name, HELD_FILES.start);
      const pane = await this.#pane(ferret, generation);
      if (pid === undefined || start === undefined || !(await files.hasPipe(name))) return ok(undefined);
      if (at === 'start' && (await proof.startOf(pid)) !== start) return ok(undefined);
      // The protocol number first: with one this build does not know, nothing is sent, nothing is started, nothing is read as
      // this build's own; the caller still learns who the agent is and may end exactly it.
      const format = await files.format(name);
      if (format !== String(HELD_PIPE_FORMAT))
        return ok(await this.#otherFormat(ferret, generation, pid, start, format));
      const erased = await files.erased(name);
      if (at !== 'start' && at.offset < erased) return ok<HeldReattached>({ kind: 'erased', generation, erased });
      const child = await this.#child(ferret, generation, pid, start, pane, at === 'start' ? erased : at.offset, true);
      return child === undefined ? err('unreadable') : ok(child);
    });
  }
  async #otherFormat(
    ferret: FerretId,
    generation: string,
    pid: number,
    start: number,
    format: string | undefined,
  ): Promise<HeldOtherFormat> {
    const info = await this.deps.files.outputInfo(`${ferret}/${generation}`);
    return {
      kind: 'other-format',
      generation,
      format,
      pid,
      start,
      outputBytes: info?.bytes,
      outputChangedAt: info?.changedAt,
      stop: async () => {
        await this.#serial(ferret, async () => this.#endPane(ferret, generation, await this.#pane(ferret, generation)));
        const gone = await endGeneration({
          clock: this.deps.clock,
          limits: this.#limits,
          gone: async () => await this.deps.proof.gone(pid, start),
          paneAbsent: async () => (await this.#sessionState(ferret, generation)) === 'absent',
          endLeader: async () => await this.#endLeader(pid, start),
        });
        return gone ? ok(undefined) : err('still-running');
      },
    };
  }
  alive(ferret: FerretId): Promise<boolean> {
    return this.#serial(ferret, () => this.#alive(ferret));
  }
  /** A DELETED ferret's folder goes, in its own queue and never while its agent runs or cannot be proved gone. `false`: it is still there. */
  forget(ferret: FerretId): Promise<boolean> {
    return this.#serial(
      ferret,
      async () => !(await this.#blocksLaunch(ferret)) && (await this.deps.files.removeFerret(ferret)),
    );
  }
  async #alive(ferret: FerretId): Promise<boolean> {
    const { files, proof } = this.deps;
    const generation = await files.current(ferret);
    if (generation === undefined) return false;
    const name = `${ferret}/${generation}`;
    const pid = await files.number(name, HELD_FILES.pid);
    const start = await files.number(name, HELD_FILES.start);
    if (pid !== undefined && start !== undefined && (await proof.startOf(pid)) === start) return true;
    return false;
  }
  async #blocksLaunch(ferret: FerretId): Promise<boolean> {
    const { files, proof, clock } = this.deps;
    const generation = await files.current(ferret);
    if (generation === undefined) return false;
    const name = `${ferret}/${generation}`;
    const pid = await files.number(name, HELD_FILES.pid);
    const start = await files.number(name, HELD_FILES.start);
    if (pid !== undefined) return start === undefined || !(await proof.gone(pid, start));
    const state = await this.#sessionState(ferret, generation);
    if (state !== 'absent') return true;
    const identity = await files.hasIdentity(name);
    if (identity === undefined) return true;
    if (!identity) return false;
    // The shell may have left during startup before its child wrote proof. Only a bounded look may delay recovery.
    const bound = Math.max(this.#limits.startDeadlineMs, this.#limits.stopGraceMs);
    for (let waited = 0; waited < bound; waited += 25) {
      const pendingPid = await files.number(name, HELD_FILES.pid);
      const pendingStart = await files.number(name, HELD_FILES.start);
      if (pendingPid !== undefined) return pendingStart === undefined || !(await proof.gone(pendingPid, pendingStart));
      if ((await files.number(name, HELD_FILES.exit)) !== undefined) break;
      await clock.sleep(milliseconds(25));
    }
    return (await this.#sessionState(ferret, generation)) !== 'absent';
  }
  async #sessionState(ferret: FerretId, generation: string): Promise<'present' | 'absent' | 'unknown'> {
    const result = await this.deps.tmux
      .execute(['has-session', '-t', `=${this.#session(ferret, generation)}`])
      .catch(() => undefined);
    if (result === undefined) return 'unknown';
    if (result.code === 0) return 'present';
    return /can't find session/iu.test(result.stderr) ||
      isServerEmpty(result.stderr) ||
      isTmuxServerAbsent(result.stderr)
      ? 'absent'
      : 'unknown';
  }
  async #child(
    ferret: FerretId,
    generation: string,
    pid: number,
    start: number,
    pane: string | undefined,
    offset: number,
    reattached: boolean,
  ): Promise<HeldChild | undefined> {
    const { files, proof, clock } = this.deps;
    const name = `${ferret}/${generation}`;
    const live = (await proof.startOf(pid)) === start;
    // No pipe to write to once nobody holds it (the agent and its holder are gone): its output is still on disk.
    const writer = live
      ? HeldWriter.open(
          files.path(name, HELD_FILES.input),
          clock,
          { retryMinMs: this.#limits.retryMinMs, retryMaxMs: this.#limits.retryMaxMs },
          {
            maxBytes: this.#limits.maxOutboxBytes,
            maxMessages: this.#limits.maxOutboxMessages,
            maxMessageBytes: this.#limits.maxMessageBytes,
          },
          reattached,
        )
      : undefined;
    const output = await files.output(name).catch(() => undefined);
    if (output === undefined) {
      writer?.close();
      return undefined;
    }
    return new HeldChild(
      {
        clock,
        files,
        proof,
        limits: this.#limits,
        punch: () => this.#puncher(),
        paneAlive: async () => pane !== undefined && (await this.#owns(ferret, generation, pane)),
        paneAbsent: async () => (await this.#sessionState(ferret, generation)) === 'absent',
        endPane: () => this.#serial(ferret, () => this.#endPane(ferret, generation, pane)),
        endLeader: () => this.#endLeader(pid, start),
      },
      name,
      generation,
      pid,
      start,
      offset,
      output,
      writer,
    );
  }
  /**
   * The holder is gone and the agent lives on in its own group (nobody heard "end the pane"). The daemon proves the leader in the same
   * step it signals the group: pid, start mark and "leads its own group" all hold, then TERM, the grace, the proof again, KILL. A
   * leader that is gone is NEVER followed by a signal to the group number: what is left of that group belongs to the ferret's slice.
   * One small race stays: a leader could exit between the proof and the signal, and its number be reused as a group leader.
   */
  async #endLeader(pid: number, start: number): Promise<void> {
    const { proof, clock } = this.deps;
    const signal = this.deps.signals ?? signalGroup;
    if (!(await proof.leadsGroup(pid, start))) return;
    signal(pid, 'SIGTERM');
    for (let waited = 0; waited < this.#limits.stopGraceMs; waited += 25) {
      if (await proof.gone(pid, start)) return;
      await clock.sleep(milliseconds(25));
    }
    if (await proof.leadsGroup(pid, start)) signal(pid, 'SIGKILL');
  }
  #session(ferret: FerretId, generation: string): string {
    return `${heldSessionName(ferret)}-${generation}`;
  }
  async #pane(ferret: FerretId, generation: string): Promise<string | undefined> {
    const recorded = await this.deps.files.pane(`${ferret}/${generation}`, generation);
    const target = recorded ?? `=${this.#session(ferret, generation)}`;
    const answer = await this.deps.tmux
      .execute(['display-message', '-p', '-t', target, '#{pane_id} #{session_name}'])
      .catch(() => undefined);
    const [pane, session] = answer?.stdout.trim().split(' ') ?? [];
    return answer?.code === 0 && /^%\d+$/u.test(pane ?? '') && session === this.#session(ferret, generation)
      ? pane
      : undefined;
  }
  async #owns(ferret: FerretId, generation: string, pane: string): Promise<boolean> {
    return (await this.deps.files.current(ferret)) === generation && (await this.#pane(ferret, generation)) === pane;
  }
  async #endPane(ferret: FerretId, generation: string, pane: string | undefined): Promise<void> {
    if (pane === undefined || !(await this.#owns(ferret, generation, pane))) return;
    // The condition and kill execute in one tmux server, even if a previous server disappeared between requests.
    await this.deps.tmux
      .execute([
        'if-shell',
        '-F',
        '-t',
        pane,
        `#{==:#{session_name},${this.#session(ferret, generation)}}`,
        killPaneArguments(pane).join(' '),
      ])
      .catch(() => undefined);
  }
}
