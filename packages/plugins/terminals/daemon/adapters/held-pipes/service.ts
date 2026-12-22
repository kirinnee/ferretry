import { randomBytes } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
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
import { killPaneArguments, newSessionArguments } from '../../lib/tmux/commands.ts';
import type { TmuxCommandPort } from '../../lib/tmux/contracts.ts';
import type { HeldFiles } from './files.ts';
import { isTmuxServerAbsent } from '../../lib/tmux/server-absent.ts';
import { isServerEmpty } from '../tmux/tmux-runner.ts';
import { HeldChild, type ProcessProof } from './held-child.ts';
import { HeldWriter } from './writer.ts';

/** One lifecycle queue per ferret, covering the check, generation creation, launch and all handle signals. */
export class HeldPipes implements HeldPipesApi {
  readonly #queues = new Map<string, Promise<unknown>>();
  constructor(
    private readonly spawn: SpawnPort,
    private readonly clock: Clock,
    private readonly tmux: TmuxCommandPort,
    private readonly files: HeldFiles,
    private readonly proof: ProcessProof,
    readonly supported: boolean,
    private readonly limits: HeldPipeLimits = HELD_PIPE_LIMITS,
    private readonly executable = 'bun',
    private readonly which?: (program: string) => Promise<string | undefined>,
  ) {}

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
  async #launch(launch: HeldPipeLaunch): Promise<Result<HeldPipe, HeldPipeRefusal>> {
    if (!this.supported) return err('unsupported');
    if (await this.#blocksLaunch(launch.ferret)) return err('already-running');
    const command = launch.command[0];
    const program = command.includes('/')
      ? isAbsolute(command)
        ? command
        : resolve(launch.cwd, command)
      : await this.which?.(command);
    if (program === undefined) return err('not-started');
    const generation = randomBytes(12).toString('hex');
    const name = `${launch.ferret}/${generation}`;
    const folder = await this.files.create(launch.ferret, generation);
    if (!folder.ok) return err(folder.error);
    const session = this.#session(launch.ferret, generation);
    const started = await this.tmux
      .execute(
        newSessionArguments({
          session,
          cwd: launch.cwd,
          command: [
            'sh',
            '-c',
            launchLine(folder.value, [program, ...launch.command.slice(1)], generation, this.limits.stopGraceMs),
          ],
        }),
      )
      .catch(() => undefined);
    if (started?.code !== 0 && (await this.#sessionState(launch.ferret, generation)) !== 'present')
      return err('no-tmux');
    for (let waited = 0; waited < this.limits.startDeadlineMs; waited += 25) {
      const pid = await this.files.number(name, HELD_FILES.pid);
      const start = await this.files.number(name, HELD_FILES.start);
      const pane = await this.files.pane(name, generation);
      if (pid !== undefined && start !== undefined && pane !== undefined) {
        const child = await this.#child(launch.ferret, generation, pid, start, pane, 0);
        return child === undefined ? err('writer-busy') : ok(child);
      }
      await this.clock.sleep(milliseconds(25));
    }
    await this.#endPane(launch.ferret, generation, await this.#pane(launch.ferret, generation));
    return err('not-started');
  }

  reattach(
    ferret: FerretId,
    at: Parameters<HeldPipesApi['reattach']>[1],
  ): Promise<Result<HeldPipe | undefined, 'writer-busy'>> {
    const offset = at === 'start' ? 0 : at.offset;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError('invalid held-pipe offset');
    return this.#serial(ferret, async () => {
      const generation = await this.files.current(ferret);
      if (generation === undefined || (at !== 'start' && generation !== at.generation)) return ok(undefined);
      const name = `${ferret}/${generation}`;
      const pid = await this.files.number(name, HELD_FILES.pid);
      const start = await this.files.number(name, HELD_FILES.start);
      const pane = await this.#pane(ferret, generation);
      if (pid === undefined || start === undefined || !(await this.files.hasPipe(name))) return ok(undefined);
      if (at === 'start' && (await this.proof.startOf(pid)) !== start) return ok(undefined);
      const child = await this.#child(ferret, generation, pid, start, pane, offset);
      return child === undefined ? err('writer-busy') : ok(child);
    });
  }
  alive(ferret: FerretId): Promise<boolean> {
    return this.#serial(ferret, () => this.#alive(ferret));
  }
  async #alive(ferret: FerretId): Promise<boolean> {
    const generation = await this.files.current(ferret);
    if (generation === undefined) return false;
    const name = `${ferret}/${generation}`;
    const pid = await this.files.number(name, HELD_FILES.pid);
    const start = await this.files.number(name, HELD_FILES.start);
    if (pid !== undefined && start !== undefined && (await this.proof.startOf(pid)) === start) return true;
    return false;
  }
  async #blocksLaunch(ferret: FerretId): Promise<boolean> {
    const generation = await this.files.current(ferret);
    if (generation === undefined) return false;
    const name = `${ferret}/${generation}`;
    const pid = await this.files.number(name, HELD_FILES.pid);
    const start = await this.files.number(name, HELD_FILES.start);
    if (pid !== undefined) return start === undefined || !(await this.proof.gone(pid, start));
    const state = await this.#sessionState(ferret, generation);
    if (state !== 'absent') return true;
    const identity = await this.files.hasIdentity(name);
    if (identity === undefined) return true;
    if (!identity) return false;
    // The shell may have left during startup before its child wrote proof. Only a bounded look may delay recovery.
    const bound = Math.max(this.limits.startDeadlineMs, this.limits.stopGraceMs);
    for (let waited = 0; waited < bound; waited += 25) {
      const pendingPid = await this.files.number(name, HELD_FILES.pid);
      const pendingStart = await this.files.number(name, HELD_FILES.start);
      if (pendingPid !== undefined)
        return pendingStart === undefined || !(await this.proof.gone(pendingPid, pendingStart));
      if ((await this.files.number(name, HELD_FILES.exit)) !== undefined) break;
      await this.clock.sleep(milliseconds(25));
    }
    return (await this.#sessionState(ferret, generation)) !== 'absent';
  }
  async #sessionState(ferret: FerretId, generation: string): Promise<'present' | 'absent' | 'unknown'> {
    const result = await this.tmux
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
  ): Promise<HeldChild | undefined> {
    const name = `${ferret}/${generation}`;
    const live = (await this.proof.startOf(pid)) === start;
    let writer: HeldWriter | undefined;
    if (live) {
      writer = new HeldWriter(
        this.spawn,
        this.files.path(name, HELD_FILES.lock),
        this.files.path(name, HELD_FILES.input),
        {
          maxBytes: this.limits.maxOutboxBytes,
          maxMessages: this.limits.maxOutboxMessages,
          maxMessageBytes: this.limits.maxMessageBytes,
        },
        this.executable,
      );
      if (!(await writer.ready)) {
        writer.close();
        // A child that exited while its writer was starting leaves the FIFO with no reader, so the writer cannot open
        // it: that is no refusal, only the same fast exit the `live` check above already tolerates. Nothing is lost —
        // its output is on disk — and a writer lock really held by another writer leaves the child alive, so stays busy.
        if (!(await this.proof.gone(pid, start))) return undefined;
        writer = undefined;
      }
    }
    const output = await this.files.output(name).catch(() => undefined);
    if (output === undefined) {
      writer?.close();
      return undefined;
    }
    return new HeldChild(
      {
        clock: this.clock,
        files: this.files,
        proof: this.proof,
        limits: this.limits,
        paneAlive: async () => pane !== undefined && (await this.#owns(ferret, generation, pane)),
        endPane: () => this.#serial(ferret, () => this.#endPane(ferret, generation, pane)),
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
  #session(ferret: FerretId, generation: string): string {
    return `${heldSessionName(ferret)}-${generation}`;
  }
  async #pane(ferret: FerretId, generation: string): Promise<string | undefined> {
    const recorded = await this.files.pane(`${ferret}/${generation}`, generation);
    const target = recorded ?? `=${this.#session(ferret, generation)}`;
    const answer = await this.tmux
      .execute(['display-message', '-p', '-t', target, '#{pane_id} #{session_name}'])
      .catch(() => undefined);
    const [pane, session] = answer?.stdout.trim().split(' ') ?? [];
    return answer?.code === 0 && /^%\d+$/u.test(pane ?? '') && session === this.#session(ferret, generation)
      ? pane
      : undefined;
  }
  async #owns(ferret: FerretId, generation: string, pane: string): Promise<boolean> {
    return (await this.files.current(ferret)) === generation && (await this.#pane(ferret, generation)) === pane;
  }
  async #endPane(ferret: FerretId, generation: string, pane: string | undefined): Promise<void> {
    if (pane === undefined || !(await this.#owns(ferret, generation, pane))) return;
    // The condition and kill execute in one tmux server, even if a previous server disappeared between requests.
    await this.tmux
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
