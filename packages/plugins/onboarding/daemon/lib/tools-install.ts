/**
 * THE ONE INSTALL JOB. One press starts ONE child that gets every ticked tool, each on its own: one that fails does not stop
 * the others. The text that runs is `scriptFor(manager, ids)` — fixed text from `tool-recipes.ts`; a request names tool ids and
 * nothing of it can become part of a command.
 *
 * What a person is told is true by construction:
 *  - the child prints a marker line per tool for PROGRESS only (`@@start`, `@@ok`, `@@failed`);
 *  - a tool is "here" ONLY when the machine is read again and has it, never from a marker or an exit code;
 *  - a tool the read does not find after its marker is "did not work", with one sentence and the line for the person's own terminal.
 *
 * Root work, once begun, is never cut off (a package manager stopped in the middle is worse than one that finishes): there is no
 * cancel. A second press while the job runs answers the running job (one install at a time).
 *
 * This commit takes no password: a machine whose sudo would ask for one gets the tool's line for the person's own terminal
 * (`getFor` in tools-read.ts) and Ferretry runs nothing there.
 */
import type { InstallJob, JobTool, ToolId, ToolsView } from '../../contract/index.ts';
import { TOOL_IDS } from '../../contract/index.ts';
import { addDuration, epochMs, type Instant, isBefore, minutes } from '@ferretry/std';
import { byHandOf, commandOf, needsRoot, scriptFor } from './tool-recipes.ts';
import { type Privilege, SUDO_FILE } from './tools-read.ts';

/** The child as the job sees it: its output lines and its end. Nothing else of it is touched. */
export interface InstallChild {
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly exited: Promise<number | null>;
}

/** Who the security log names: the CALLER of the press. */
export interface ToolsActor {
  readonly kind: 'host' | 'device' | 'warden' | 'anonymous' | 'connector';
  readonly deviceId?: string;
}

export interface ToolsInstallDeps {
  /**
   * Starts a program with a sealed environment and `LC_ALL=C`; stdin is closed at once, or it is exactly `stdin` (the password line of
   * one sudo) and then closed. The caller overwrites that buffer once the child has read it.
   */
  start(program: string, args: readonly string[], stdin?: Uint8Array): InstallChild;
  /** The daemon's clock: the pause after three wrong passwords is counted here, not in the page. */
  now(): Instant;
  /** For tests only: the file started as sudo (default the fixed `/usr/bin/sudo`; never a setting or a variable). */
  sudo?: string;
  /** Reads the machine again (the same reading `GET /v1/onboarding/tools` makes). */
  read(): Promise<ToolsView>;
  privilege(): Promise<Privilege>;
  /** Names and outcomes only. A write that fails never stops the install. */
  audit(entry: {
    readonly actor: ToolsActor;
    readonly outcome: 'succeeded' | 'failed';
    readonly detail: Readonly<Record<string, string | number | boolean>>;
  }): Promise<void>;
}

/** A press the daemon refuses before anything starts, in one plain sentence. */
export class ToolsRefused extends Error {}

const NEEDS_PASSWORD = 'This one needs your computer’s password.';
const NO_RECIPE = 'Ferretry does not install this one on this computer.';
const STOPPED_BEFORE = 'The install stopped before it got to this one.';
const WRONG_PASSWORD = 'That password was not accepted. Nothing was changed.';
/** Three wrong passwords, then a pause: the one number each of these is. */
const WRONG_PASSWORD_LIMIT = 3;
const PASSWORD_PAUSE = minutes(15);
const PAUSED = (until: Instant, now: Instant): string =>
  `Too many wrong passwords. Try again in ${Math.max(1, Math.ceil((epochMs(until) - epochMs(now)) / 60_000))} minutes.`;
/**
 * What sudo says (LC_ALL=C) when it refuses for a reason that is NOT a wrong password: no guess was made, so none is counted. EVERY other
 * press with a password that did not reach the first marker counts as a guess (sudo and sudo-rs word a wrong password differently, and a
 * word we do not know must not give an unlimited number of tries).
 */
const NOT_A_GUESS_SAID = /not in the sudoers file|I'm sorry .*I'm afraid I can't do that|not allowed to/i;
const SUDO_REFUSED = 'The system did not let the install start. Nothing was changed.';
const COULD_NOT_TELL = 'Ferretry could not tell whether it is here.';

const lines = async (stream: ReadableStream<Uint8Array>, each: (line: string) => void): Promise<void> => {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += decoder.decode(value, { stream: true });
      let at = rest.indexOf('\n');
      while (at >= 0) {
        each(rest.slice(0, at));
        rest = rest.slice(at + 1);
        at = rest.indexOf('\n');
      }
    }
  } catch {
    // a closed pipe ends the reading
  }
  if (rest !== '') each(rest);
};

const drain = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
  const reader = stream.getReader();
  try {
    for (;;) if ((await reader.read()).done) break;
  } catch {
    // nothing is kept of what a package manager says
  }
};

type Mutable = { id: ToolId; state: JobTool['state']; why?: string; byHand?: string };
type RunningJob = {
  id: string;
  state: 'running' | 'finished';
  tools: Mutable[];
  refused?: 'wrong-password' | 'paused';
  triesLeft?: number;
};

export class ToolsInstaller {
  private job: RunningJob | undefined;
  private wrong = 0;
  private paused: Instant | undefined;
  private starting: Promise<InstallJob> | undefined;
  private count = 0;

  constructor(private readonly deps: ToolsInstallDeps) {}

  private now(): Instant {
    return this.deps.now();
  }

  /** The running job, or the last one that finished; `undefined` before the first press. */
  current(): InstallJob | undefined {
    return this.job === undefined ? undefined : this.snapshot(this.job);
  }

  private nextNumber(): number {
    this.count += 1;
    return this.count;
  }

  /** When the pause after three wrong passwords ends, or `undefined` when there is none (it ends by itself). */
  pausedUntil(): Instant | undefined {
    if (this.paused !== undefined && !isBefore(this.now(), this.paused)) this.paused = undefined;
    return this.paused;
  }

  private snapshot(job: RunningJob): InstallJob {
    return {
      id: job.id,
      state: job.state,
      ...(job.refused === undefined ? {} : { refused: job.refused }),
      ...(job.triesLeft === undefined ? {} : { triesLeft: job.triesLeft }),
      tools: job.tools.map(tool => ({
        id: tool.id,
        state: tool.state,
        ...(tool.why === undefined ? {} : { why: tool.why }),
        ...(tool.byHand === undefined ? {} : { byHand: tool.byHand }),
      })),
    };
  }

  /** Starts the job for these tool ids, or answers the one that is running. */
  async start(ids: readonly ToolId[], by: ToolsActor, password?: string): Promise<InstallJob> {
    if (this.job?.state === 'running') return this.snapshot(this.job);
    if (this.starting !== undefined) return await this.starting;
    const begun = this.begin(ids, by, password).finally(() => {
      this.starting = undefined;
    });
    this.starting = begun;
    return await begun;
  }

  private async begin(ids: readonly ToolId[], by: ToolsActor, password?: string): Promise<InstallJob> {
    const until = this.pausedUntil();
    if (password !== undefined && until !== undefined) throw new ToolsRefused(PAUSED(until, this.now()));
    const view = await this.deps.read();
    const wanted = TOOL_IDS.filter(id => ids.includes(id));
    const offered = wanted.filter(id => view.tools.some(row => row.id === id));
    if (offered.length === 0) throw new ToolsRefused('None of those tools is offered on this computer.');
    const privilege = needsRoot(view.manager) ? await this.deps.privilege().catch((): Privilege => 'unknown') : 'root';
    // A password is used ONLY where sudo asks for one: where it asks nothing, or we are root, it is not read at all.
    const usePassword = password !== undefined && needsRoot(view.manager) && privilege === 'asks';
    const job: RunningJob = {
      id: `tools-${this.nextNumber()}`,
      state: 'running',
      tools: offered.map((id): Mutable => {
        const row = view.tools.find(entry => entry.id === id);
        if (row?.state === 'present') return { id, state: 'here' };
        if (row?.state !== 'missing') return { id, state: 'failed', why: COULD_NOT_TELL };
        const hasRecipe = commandOf(view.manager, id) !== undefined;
        const runs = hasRecipe && (privilege === 'root' || privilege === 'free' || usePassword);
        if (runs) return { id, state: 'waiting' };
        return {
          id,
          state: 'failed',
          why: hasRecipe ? NEEDS_PASSWORD : NO_RECIPE,
          byHand: byHandOf(view.manager, id),
        };
      }),
    };
    this.job = job;
    const runnable = job.tools.filter(tool => tool.state === 'waiting').map(tool => tool.id);
    const script = scriptFor(view.manager, runnable);
    await this.record(by, 'succeeded', { step: 'started', tools: offered.join(','), runnable: runnable.length });
    if (script === undefined || runnable.length === 0) {
      job.state = 'finished';
      await this.record(by, 'succeeded', {
        step: 'finished',
        tools: offered.join(','),
        here: job.tools.filter(tool => tool.state === 'here').length,
        failed: job.tools.filter(tool => tool.state === 'failed').length,
      });
      return this.snapshot(job);
    }
    // Already root, or Homebrew (runs as the person): the script runs as it is. Otherwise `sudo -n` (no password asked: it said yes).
    const direct = !needsRoot(view.manager) || privilege === 'root';
    // With a password: ONE `sudo -k -S -p ''` (nothing remembered, the password read once from stdin, no prompt text); the script's own
    // first line closes the commands' stdin, so none of them can read what is left.
    const args = direct
      ? ['-c', script]
      : usePassword
        ? ['-k', '-S', '-p', '', '--', '/bin/sh', '-c', script]
        : ['-n', '-k', '--', '/bin/sh', '-c', script];
    const stdin = usePassword && password !== undefined ? new TextEncoder().encode(`${password}\n`) : undefined;
    void this.run(job, view.manager, runnable, direct ? '/bin/sh' : (this.deps.sudo ?? SUDO_FILE), args, by, stdin);
    return this.snapshot(job);
  }

  private async run(
    job: RunningJob,
    manager: ToolsView['manager'],
    runnable: readonly ToolId[],
    program: string,
    args: readonly string[],
    by: ToolsActor,
    stdin?: Uint8Array,
  ): Promise<void> {
    const toolOf = (id: string): Mutable | undefined => job.tools.find(tool => tool.id === id);
    let began = false;
    let said = '';
    let settling: Promise<void> = Promise.resolve();
    // Reads the machine again for one tool. Present: here, whatever a marker or an exit code said. Absent: while the install still
    // runs it keeps waiting; at the end it did not work, and the sentence says whether it was tried (`installing`) or never reached.
    const settle = (id: ToolId, final: boolean): void => {
      settling = settling.then(async () => {
        const tool = toolOf(id);
        if (tool === undefined || tool.state === 'here' || tool.state === 'failed') return;
        const view = await this.deps.read().catch(() => undefined);
        const row = view?.tools.find(entry => entry.id === id);
        if (row?.state === 'present') {
          tool.state = 'here';
          return;
        }
        if (!final && row?.state === 'missing') return;
        const tried = tool.state === 'installing';
        tool.state = 'failed';
        // A tool that was tried and is not there afterwards: the machine does not say why, so neither does the row.
        const why =
          row === undefined || row.state === 'unknown'
            ? COULD_NOT_TELL
            : tried
              ? undefined
              : began
                ? STOPPED_BEFORE
                : job.refused === 'wrong-password' || job.refused === 'paused'
                  ? WRONG_PASSWORD
                  : SUDO_REFUSED;
        if (why !== undefined) tool.why = why;
        tool.byHand = byHandOf(manager, id);
      });
    };
    try {
      const child = this.deps.start(program, args, stdin);
      const reading = lines(child.stdout, line => {
        if (line === '@@begin') {
          began = true;
          stdin?.fill(0);
        }
        const [marker, id] = line.split(' ');
        const tool = id === undefined ? undefined : toolOf(id);
        if (tool === undefined) return;
        if (marker === '@@start' && tool.state === 'waiting') tool.state = 'installing';
        else if (marker === '@@ok' || marker === '@@failed') {
          if (tool.state === 'waiting') tool.state = 'installing';
          settle(tool.id, marker === '@@failed');
        }
      });
      const err =
        stdin === undefined
          ? drain(child.stderr)
          : lines(child.stderr, line => (said = `${said}${line}\n`.slice(0, 4000)));
      await Promise.all([reading, err, child.exited]);
    } catch {
      // The child could not start or its pipes broke: every tool not yet settled is looked at again below.
    }
    stdin?.fill(0);
    if (stdin !== undefined) this.countPassword(job, began, said);
    for (const id of runnable) settle(id, true);
    await settling;
    job.state = 'finished';
    const here = job.tools.filter(tool => tool.state === 'here').map(tool => tool.id);
    const failed = job.tools.filter(tool => tool.state === 'failed').map(tool => tool.id);
    await this.record(by, failed.length === 0 ? 'succeeded' : 'failed', {
      step: 'finished',
      here: here.join(','),
      failed: failed.join(','),
    });
  }

  /** After a run that was given a password: marker seen = sudo said yes (count cleared); no marker and sudo said the password was wrong = counted. */
  private countPassword(job: RunningJob, began: boolean, said: string): void {
    if (began) {
      this.wrong = 0;
      return;
    }
    if (NOT_A_GUESS_SAID.test(said)) return;
    this.wrong += 1;
    if (this.wrong >= WRONG_PASSWORD_LIMIT) {
      this.wrong = 0;
      this.paused = addDuration(this.now(), PASSWORD_PAUSE);
      job.refused = 'paused';
      return;
    }
    job.refused = 'wrong-password';
    job.triesLeft = WRONG_PASSWORD_LIMIT - this.wrong;
  }

  private async record(
    actor: ToolsActor,
    outcome: 'succeeded' | 'failed',
    detail: Readonly<Record<string, string | number | boolean>>,
  ): Promise<void> {
    try {
      await this.deps.audit({ actor, outcome, detail });
    } catch {
      // An audit that cannot be written never stops an install.
    }
  }
}
