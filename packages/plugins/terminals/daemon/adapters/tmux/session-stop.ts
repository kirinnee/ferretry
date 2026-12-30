import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { isTmuxServerAbsent } from '../../lib/tmux/server-absent.ts';
import { killSessionArguments } from '../../lib/tmux/commands.ts';
import { GUARD_REFUSED, guardedWriteArguments } from '../../lib/tmux/write-guard.ts';
import {
  DEFAULT_TREE_END_TIMES,
  type DoomedProcess,
  endDoomed,
  nameDoomed,
  StillRunningError,
  withoutTwins,
} from './session-tree-end.ts';
import { agentScopeInCommand } from '../../lib/cgroups/scope.ts';
import { scopeBelongsTo } from './pane-process-host.ts';
import {
  ferretTmuxSession,
  isFerretSession,
  isSessionAbsent,
  type PaneFacts,
  type TmuxRunnerOptions,
} from './tmux-runner.ts';

/** After a second press the harness gets this long to leave before it may be asked once more. */
const AGAIN_MS = 400;
/** A harness that still asks after so many more presses is ended by force, as one that never asks. */
const AGAIN_PRESSES = 3;
/** One pane of the session that is being stopped: whether its program ended, which one it is, and where its cursor stands. */
const LEAVING_FACTS = '#{pane_dead}|#{pane_id}|#{pane_pid}|#{cursor_y}|#{pane_current_command}';

interface LeavingPane {
  readonly pane: string;
  readonly pid: number;
  readonly row: number;
  readonly command: string;
}

/** The stop owns launch identities independently of the life of tmux's panes and sessions. */
export class SessionStop {
  readonly #scopes = new Map<string, string>();
  readonly #byHandle = new Map<RunnerHandle, string>();
  /** What the next stop of a session ends as well: what was noted before it ({@link noteStarted}), and what the last one could not end. */
  readonly #left = new Map<string, readonly DoomedProcess[]>();
  readonly #spared = new Map<string, number>();
  /** The agents that have no pane (held over a pipe), by number and start, each with the group it was started in. */
  readonly #agents = new Map<string, { readonly process: DoomedProcess; readonly scope: string | undefined }>();
  constructor(
    private readonly options: TmuxRunnerOptions,
    private readonly readFacts: (handle: RunnerHandle) => Promise<PaneFacts | undefined>,
  ) {}

  async recordScope(ferret: string, scope: string | undefined): Promise<void> {
    const session = ferretTmuxSession(ferret);
    await this.options.scopes?.recordScope(session, scope);
    if (scope === undefined) this.#scopes.delete(session);
    else this.#scopes.set(session, scope);
  }

  /** Records `scope` only while the scope recorded for this ferret is still `expected`: a look that outlived a stop and a new start must not overwrite the new start's scope. */
  async recordScopeIf(ferret: string, expected: string | undefined, scope: string): Promise<void> {
    if (this.#scopes.get(ferretTmuxSession(ferret)) !== expected) return;
    await this.recordScope(ferret, scope);
  }

  rememberPane(ferret: string, handle: RunnerHandle): void {
    this.#byHandle.set(handle, ferret);
  }

  /**
   * An agent without a pane began as `pid`. Its start is kept, so a number given out anew is never taken for it, and the group its command
   * names; without a command (a new daemon joined the agent again) the group on record stays. A read or a write that fails costs only
   * this record: the agent is not to fail for it, and what stands on no record is not ended.
   */
  async agentBegan(ferret: string, pid: number, command: readonly string[] | undefined): Promise<void> {
    const session = ferretTmuxSession(ferret);
    this.#agents.delete(session);
    try {
      const start = await this.options.processes?.startOf(pid);
      const know = (scope: string | undefined): void => {
        if (start !== undefined) this.#agents.set(session, { process: { pid, start }, scope });
      };
      if (command === undefined) {
        // The record is the agent's own only while no window runs: a ferret that was moved to one has that window's group on it.
        know(undefined);
        if (!(await this.hasLiveWindow(session))) know(await this.scopeToSweep(session, ferret));
        return;
      }
      const scope = agentScopeInCommand(command);
      know(scope);
      await this.recordScope(ferret, scope);
    } catch (error) {
      this.options.log?.warn('could not keep what is needed to end all of a ferret', {
        ferret,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Ends a ferret whose agent has no pane: names what stands below the agent and in the ferret's group, lets `endAgent` end the agent, names
   * once more (what it started on its way out), and ends all of it as after a pane's kill. A naming that fails throws before anything ended.
   * A ferret that was moved to a window since has ITS group on the record: a late stop of the old agent then goes by the group that agent was
   * started in, in every look, and leaves the record alone.
   */
  async endWithAgent(ferret: string, endAgent: () => Promise<void>): Promise<void> {
    const session = ferretTmuxSession(ferret);
    const agent = this.#agents.get(session);
    const inWindow = await this.hasLiveWindow(session);
    // Read once: a move to a window while this stop is on writes another group on the record.
    const scope = inWindow ? agent?.scope : await this.scopeToSweep(session, ferret);
    const group = async () => scope;
    const name = async () => await this.nameBelow(session, ferret, agent === undefined ? [] : [agent.process], group);
    const before = await name();
    await endAgent();
    await this.endProcesses(session, withoutTwins([...before, ...(await name())]), ferret, group);
    this.#agents.delete(session);
    // Only the record this stop went by is dropped: the one a new start wrote meanwhile is that start's.
    const recorded = await this.scopeToSweep(session, ferret).catch(() => undefined);
    if (!inWindow && recorded === scope) await this.recordScope(ferret, undefined).catch(() => undefined);
  }

  /**
   * Names what the ferret started, in its window or below its agent, and keeps it for the next stop. Each is kept with its start, so a
   * number given out anew by then is not ended; the guards of a stop hold here too, for it is the same naming.
   */
  async noteStarted(ferret: string): Promise<void> {
    const session = ferretTmuxSession(ferret);
    const agent = this.#agents.get(session);
    const named = (await this.hasLiveWindow(session))
      ? await this.nameSession(session, ferret)
      : await this.nameBelow(session, ferret, agent === undefined ? [] : [agent.process]);
    this.#left.set(session, withoutTwins([...(this.#left.get(session) ?? []), ...named]));
  }

  /** Whether this ferret runs in a terminal window now. An answer that is neither yes nor no is thrown: nothing may be ended on a guess. */
  private async hasLiveWindow(session: string): Promise<boolean> {
    if (this.options.processes === undefined) return false;
    const target = ['-t', `=${session}`];
    // Whether the session is there is asked first: `list-panes` says "can't find window" of one that is not, while any other session runs.
    const present = await this.options.tmux.execute(['has-session', ...target]);
    const panes =
      present.code === 0
        ? await this.options.tmux.execute(['list-panes', '-s', ...target, '-F', '#{pane_dead}'])
        : present;
    if (panes.code === 0) return panes.stdout.split('\n').some(line => line.trim() === '0');
    if (isSessionAbsent(panes.stderr)) return false;
    throw new Error(
      `could not read whether ${session} runs in a window (${panes.stderr.trim() || `tmux exited ${String(panes.code)}`}), so it was not stopped`,
    );
  }

  async stop(
    handle: RunnerHandle,
    how: 'polite' | 'now',
    ferret?: string,
    asksAgain: readonly string[] = [],
  ): Promise<void> {
    const facts = await this.readFacts(handle);
    ferret ??= this.#byHandle.get(handle);
    // Nothing, or ANOTHER ferret's pane (or a person's shell), behind this handle: the pane id says nothing about this
    // ferret, so nothing is pressed or killed through it. Its own session is stopped by its exact name, as v4 did.
    if (facts === undefined || !(ferret === undefined || facts.session === ferretTmuxSession(ferret))) {
      if (ferret !== undefined) await this.stopByName(ferret, how, asksAgain);
      return;
    }
    // Only a ferret's session is ever ended through a handle: a pane id of a person's shell is not ours to end.
    const ours = isFerretSession(facts.session);
    // Every process under the session's panes is NAMED before anything is signalled: afterwards they are children of init.
    let doomed = ours ? await this.nameSession(facts.session, ferret, facts.pid) : [];
    if (how === 'polite' && !facts.dead) {
      // The harness's own interrupt first, then a bounded wait for the session to end by itself. A refusal is thrown:
      // a polite stop that reached nothing is never taken for one that did. A session still there after the grace is
      // ended as a `now` stop ends it: a stop is only reported once the ferret is really gone.
      const asked = ours && asksAgain.length > 0 ? (await this.leaving(facts.session)).only : undefined;
      const pressed = await this.options.tmux.execute(['send-keys', '-t', handle, 'C-c']);
      if (pressed.code !== 0)
        throw new Error(
          `could not interrupt ${facts.session}: ${pressed.stderr.trim() || `tmux exited ${String(pressed.code)}`}`,
        );
      if (!ours) return;
      doomed = await this.untilSessionEnds(facts.session, doomed, ferret, asked, asksAgain);
    }
    if (ours) {
      const killed = await this.options.tmux.execute(killSessionArguments(facts.session));
      // A session that went away between the read and the kill is the stop already made; any other refusal is not.
      if (killed.code !== 0 && !/can't find session/iu.test(killed.stderr) && !isTmuxServerAbsent(killed.stderr))
        throw new Error(
          `could not stop ${facts.session}: ${killed.stderr.trim() || `tmux exited ${String(killed.code)}`}`,
        );
      await this.endProcesses(facts.session, doomed, ferret);
    }
  }

  /**
   * Stops `ferret`'s own session by its EXACT name (`=fy-<id>`: a bare name is a prefix match that could name another
   * ferret's), for a handle that does not lead to it. Polite sends the harness's interrupt to a session that still has a live
   * pane and otherwise (every pane dead, or `now`) kills the session. Its recorded scope is ended even without a session.
   */
  private async stopByName(ferret: string, how: 'polite' | 'now', asksAgain: readonly string[]): Promise<void> {
    let session: string;
    try {
      session = ferretTmuxSession(ferret);
    } catch {
      return;
    }
    const exact = `=${session}`;
    // Only an ANSWER that the session is not there stops nothing. A has-session that throws, or fails any other way, proves
    // nothing about the session, and returning quietly would let the caller settle a possibly live ferret `stopped`.
    const present = await this.options.tmux.execute(['has-session', '-t', exact]).catch((error: unknown) => {
      throw new Error(
        `could not check whether ${session} is running (${error instanceof Error ? error.message : String(error)}), so it was not stopped; it may still be running`,
      );
    });
    if (present.code !== 0) {
      if (isSessionAbsent(present.stderr)) {
        await this.endProcesses(session, await this.nameSession(session, ferret), ferret);
        return;
      }
      const why = present.stderr.trim() || `tmux exited ${String(present.code)}`;
      this.options.log?.warn(`Could not check whether ${session} is running, so it was not stopped: ${why}`, {
        session,
      });
      throw new Error(
        `could not check whether ${session} is running (${why}), so it was not stopped; it may still be running`,
      );
    }
    let doomed = await this.nameSession(session, ferret);
    if (how === 'polite') {
      const panes = await this.options.tmux
        .execute(['list-panes', '-s', '-t', exact, '-F', '#{pane_dead}'])
        .catch((error: unknown) => ({
          code: 1,
          stdout: '',
          stderr: error instanceof Error ? error.message : String(error),
        }));
      // A failed read is not proof that no pane is live: it says nothing, and the answer to nothing is not a kill.
      // That the session is not there IS an answer (it ended between the check and the read: already stopped).
      if (panes.code !== 0) {
        if (isSessionAbsent(panes.stderr)) {
          await this.endProcesses(session, doomed, ferret);
          return;
        }
        const why = panes.stderr.trim() || `tmux exited ${String(panes.code)}`;
        this.options.log?.warn(`Could not read the panes of ${session}, so it was not stopped: ${why}`, { session });
        throw new Error(
          `could not read the panes of ${session} (${why}), so it was not stopped; it may still be running`,
        );
      }
      const live = panes.stdout.split('\n').some(line => line.trim() === '0');
      if (live) {
        // `send-keys` wants a PANE target: `=fy-<id>` alone is parsed as a pane name and tmux answers "can't find pane",
        // while `=fy-<id>:` is the exact session's active pane. A refusal is thrown, so a polite stop that reached
        // nothing is never taken for one that did (the caller would settle the ferret `stopped` over a running session).
        const asked = asksAgain.length > 0 ? (await this.leaving(session)).only : undefined;
        const pressed = await this.options.tmux.execute(['send-keys', '-t', `${exact}:`, 'C-c']);
        if (pressed.code !== 0)
          throw new Error(`could not interrupt ${session}: ${pressed.stderr.trim() || `tmux exited ${pressed.code}`}`);
        doomed = await this.untilSessionEnds(session, doomed, ferret, asked, asksAgain);
      }
    }
    const killed = await this.options.tmux.execute(['kill-session', '-t', exact]);
    // A session that went away between the check and the kill is the stop already made; any other refusal is not.
    if (killed.code !== 0 && !/can't find session/iu.test(killed.stderr) && !isTmuxServerAbsent(killed.stderr))
      throw new Error(`could not stop ${session}: ${killed.stderr.trim() || `tmux exited ${killed.code}`}`);
    await this.endProcesses(session, doomed, ferret);
  }

  private async sleepFor(ms: number): Promise<void> {
    await this.options.sleep?.(ms);
  }

  /**
   * Every process under `session`'s panes (its pane roots, `first` among them, and their descendants), named now. Nothing
   * without a process host: a fixture that cannot read processes cannot prove them gone either.
   */
  private async nameSession(
    session: string,
    ferret: string | undefined,
    first?: number,
  ): Promise<readonly DoomedProcess[]> {
    const host = this.options.processes;
    if (host === undefined) return [];
    const listed = await this.options.tmux
      .execute(['list-panes', '-s', '-t', `=${session}`, '-F', '#{pane_pid}'])
      .catch((error: unknown) => ({
        code: 1,
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
      }));
    // Only an ANSWER that the session or the server is not there means "no panes". Any other failure leaves its programs unnamed.
    if (listed.code !== 0 && !isSessionAbsent(listed.stderr))
      throw new Error(
        `could not read the panes of ${session} (${listed.stderr.trim() || `tmux exited ${String(listed.code)}`}), so it was not stopped; it may still be running`,
      );
    const roots = [
      ...(first === undefined ? [] : [first]),
      ...(listed.code !== 0
        ? []
        : listed.stdout
            .split('\n')
            .map(line => Number(line.trim()))
            .filter(pid => Number.isSafeInteger(pid) && pid > 1)),
    ];
    return await this.nameBelow(session, ferret, [...new Set(roots)]);
  }

  /** What stands below `roots` and in `group` (the one recorded for this ferret), named now. */
  private async nameBelow(
    session: string,
    ferret: string | undefined,
    roots: readonly (number | DoomedProcess)[],
    group = async () => await this.scopeToSweep(session, ferret),
  ): Promise<readonly DoomedProcess[]> {
    const host = this.options.processes;
    if (host === undefined) return [];
    const scope = await group();
    return await nameDoomed(host, roots, scope, ferret, pid => this.leftRunning(session, pid));
  }

  /** One line for the person, once for each program: its number, never its command line (addresses and keys can stand in there). */
  private leftRunning(session: string, pid: number): void {
    if (this.#spared.get(session) === pid) return;
    this.#spared.set(session, pid);
    this.options.log?.warn(
      `Left running below ${session}: pid ${String(pid)} looks like a browser of your own, not the ferret's`,
      {
        session,
      },
    );
  }

  /** The scope recorded at the launch, when it is this ferret's. */
  private async scopeToSweep(session: string, ferret: string | undefined): Promise<string | undefined> {
    const recorded = this.#scopes.get(session) ?? (await this.options.scopes?.scopeOf(session));
    return recorded !== undefined && ferret !== undefined && scopeBelongsTo(recorded, ferret) ? recorded : undefined;
  }

  /**
   * After a polite stop's interrupt: waits up to the grace for the harness to leave by itself and answers what was named
   * (the processes named again, so one that started meanwhile is not missed). A session that is still there is the
   * caller's to end. A pane outlives its program (`remain-on-exit`), so a session whose every pane is DEAD has ended: waiting for the session itself
   * to go would always spend the whole grace. A harness that asks for the key once more (`asksAgain`) is given it.
   */
  private async untilSessionEnds(
    session: string,
    named: readonly DoomedProcess[],
    ferret: string | undefined,
    asked: LeavingPane | undefined,
    asksAgain: readonly string[],
  ): Promise<readonly DoomedProcess[]> {
    const grace = this.options.politeGraceMs ?? 5_000;
    const poll = this.options.treeEnd?.pollMs ?? DEFAULT_TREE_END_TIMES.pollMs;
    let presses = 0;
    let rest = 0;
    for (let waited = 0; waited < grace; waited += poll) {
      const { ended, only } = await this.leaving(session);
      if (ended) break;
      // Still the very program that got the first press: whatever runs in the pane after it is not asked anything.
      const same =
        only !== undefined && only.pane === asked?.pane && only.pid === asked.pid && only.command === asked.command;
      if (same && rest <= 0 && presses < AGAIN_PRESSES && (await this.pressAgain(session, only, asksAgain))) {
        presses += 1;
        rest = AGAIN_MS;
      }
      rest -= poll;
      await this.sleepFor(poll);
    }
    const again = await this.nameSession(session, ferret);
    return withoutTwins([...named, ...again]);
  }

  /** Whether everything in the session has ended (it is gone, or its every pane is dead), and its pane when it is only one. A look that fails says neither. */
  private async leaving(session: string): Promise<{ readonly ended: boolean; readonly only: LeavingPane | undefined }> {
    const seen = await this.options.tmux
      .execute(['list-panes', '-s', '-t', `=${session}`, '-F', LEAVING_FACTS])
      .catch(() => undefined);
    if (seen === undefined) return { ended: false, only: undefined };
    const panes = seen.stdout.split('\n').filter(line => line.trim() !== '');
    const [first, ...more] = panes;
    if (seen.code !== 0 || (first !== undefined && panes.every(line => line.startsWith('1|'))))
      return { ended: true, only: undefined };
    if (first === undefined || more.length > 0) return { ended: false, only: undefined };
    const [, pane = '', pid = '', row = '', command = ''] = first.split('|');
    return { ended: false, only: { pane, pid: Number(pid), row: Number(row), command } };
  }

  /**
   * The interrupt key once more, if a row that begins with the harness's own words for asking it stands on the screen NOW: tmux compares the row, the program and its
   * number in the very command that presses, so a harness that left in between gets no key, and neither does a shell under it.
   */
  private async pressAgain(session: string, at: LeavingPane, asksAgain: readonly string[]): Promise<boolean> {
    for (const row of asksAgain) {
      const write = guardedWriteArguments(
        at.pane,
        { panePid: at.pid, command: at.command, cursorRow: at.row, session, onScreenRowStart: row },
        `send-keys -t ${at.pane} C-c`,
      );
      if (write === undefined) return false;
      const pressed = await this.options.tmux.execute(write).catch(() => undefined);
      if (pressed?.code === 0 && !pressed.stdout.includes(GUARD_REFUSED)) return true;
    }
    return false;
  }

  /**
   * Once the session is killed: ends every process that was named under it and what it started since, or throws that one could not be
   * ended. What a stop could not end is kept, and the next stop of the session begins with it: by then there is no pane to find it under,
   * and an empty list would say "done" over a program that still runs.
   */
  private async endProcesses(
    session: string,
    doomed: readonly DoomedProcess[],
    ferret: string | undefined,
    group = async () => await this.scopeToSweep(session, ferret),
  ): Promise<void> {
    const host = this.options.processes;
    if (host === undefined) return;
    const all = withoutTwins([...(this.#left.get(session) ?? []), ...doomed]);
    this.#left.set(session, all);
    try {
      const scope = await group();
      await endDoomed(
        host,
        all,
        session,
        ms => this.sleepFor(ms),
        this.options.treeEnd ?? DEFAULT_TREE_END_TIMES,
        async roots =>
          roots.length === 0 && scope === undefined
            ? []
            : await nameDoomed(host, roots, scope, ferret, pid => this.leftRunning(session, pid)),
      );
    } catch (error) {
      if (error instanceof StillRunningError) this.#left.set(session, error.left);
      throw error;
    }
    this.#left.delete(session);
  }
}
