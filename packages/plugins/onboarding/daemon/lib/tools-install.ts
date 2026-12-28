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
import type { InstallJob, JobNix, JobTool, ToolId, ToolsView, ToolWay } from '../../contract/index.ts';
import { TOOL_IDS } from '../../contract/index.ts';
import { addDuration, epochMs, type Instant, isBefore, minutes } from '@ferretry/std';
import type { NixInstaller } from './nix-pin.ts';
import {
  isPlainPath,
  NIX_LEFT_OUT_WORDS,
  HOME_ELSEWHERE,
  NIX_BY_HAND,
  HALF_BY_HAND,
  ODD_HOME,
  type NixLeftOutWord,
  nixIdsOf,
  personScriptFor,
  rootScriptFor,
} from './nix-recipes.ts';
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
  /** The Nix way (absent: the system manager only). Everything a press needs to go by Nix, each a fixed act of ours. */
  readonly nix?: {
    /** Downloads the pinned installer AS THE PERSON; the path of the file, or `undefined` when it could not (releases.nixos.org not reached). */
    download(): Promise<{ readonly path: string; readonly installer: NixInstaller } | undefined>;
    /** The downloaded installer is taken away when the root run is over. */
    cleanup(): Promise<void>;
    /** Switches `~/.local/share/ferretry/nix/now` to this pin's profile (a new link beside it, then a plain rename); false when it could not. */
    switchLink(): Promise<'moved' | 'lost' | 'failed'>;
    /** Links the fonts of the profile into the person's own fonts folder, through `now`. */
    fontsLink(): Promise<void>;
    /** Our own note: began (before the installer) or done (after the programs are in). Words for the page only. */
    note(state: 'began' | 'done'): Promise<void>;
    /** The way the person pressed with (the tick box), stored so a reload shows it again. Optional: a failure here never stops a press. */
    choose?(way: ToolWay): Promise<void>;
    /** Our own folders are there or can be made the safe way (the person's, 700, no link): asked right before the press. */
    folderOk?(): Promise<boolean>;
    /** Ferretry's own home folder (the profile lives under it): the daemon's real one. */
    dataHome(): Promise<string | undefined>;
  };
  /**
   * Loads one program Ferretry gets itself (a row with `load`), asked by its id and nothing else; its owner checks and places it.
   * `undefined`: that owner is off now.
   */
  readonly load?: (
    id: ToolId,
  ) => Promise<{ readonly installed: true } | { readonly installed: false; readonly sentence: string } | undefined>;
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
const BUSY = 'Another install is running on this computer. Nothing was changed.';
const NO_WAY = 'The page did not say which way to install, so the system’s own packages are used.';
const MAC_NIX = 'Ferretry does not install Nix on a Mac yet, so Homebrew is used.';
const DOWNLOAD = 'This computer could not reach releases.nixos.org.';
/** One fixed sentence per reason word: no text of the machine is ever in one. */
const LEFT_OUT: Readonly<Record<NixLeftOutWord, string>> = {
  there:
    'Nix appeared on this computer just now, so it was not installed again and the system’s own packages are used.',
  nixos: 'This is NixOS, which has its own Nix, so the system’s own packages are used.',
  systemd: 'Nix needs systemd, which this computer does not run, so the system’s own packages are used.',
  sha: 'The Nix download was not the file we expect, so it was not run.',
  installer: 'The Nix installer stopped, so the system’s own packages are used.',
  half: 'Nix is half installed on this computer, so the system’s own packages are used.',
  folder: 'Ferretry could not make its own folder for Nix safely here, so nothing was installed through Nix.',
};
const isLeftOutWord = (word: string | undefined): word is NixLeftOutWord =>
  NIX_LEFT_OUT_WORDS.some(known => known === word);
const LINK_LOST =
  'The new set lacks a program the old one had, so the link was not moved and nothing on the search path changed.';
const STILL_MISSING = 'The install ran, but this program is still not on the computer. The line below is yours to run.';
const TIMED_OUT = 'The programs could not be fetched from cache.nixos.org. Try again in a minute.';
const NOT_ANSWERED = 'It did not answer when asked, so it was not put on the search path.';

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
  way?: ToolWay;
  nix?: JobNix;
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
      ...(job.way === undefined ? {} : { way: job.way }),
      ...(job.nix === undefined
        ? {}
        : { nix: { state: job.nix.state, ...(job.nix.why === undefined ? {} : { why: job.nix.why }) } }),
      tools: job.tools.map(tool => ({
        id: tool.id,
        state: tool.state,
        ...(tool.why === undefined ? {} : { why: tool.why }),
        ...(tool.byHand === undefined ? {} : { byHand: tool.byHand }),
      })),
    };
  }

  /** Starts the job for these tool ids by this way, or answers the one that is running. */
  async start(
    ids: readonly ToolId[],
    by: ToolsActor,
    password?: string,
    way?: ToolWay,
    step?: 'nix',
  ): Promise<InstallJob> {
    if (this.job?.state === 'running') return this.snapshot(this.job);
    if (this.starting !== undefined) return await this.starting;
    const begun = this.begin(ids, by, password, way, step).finally(() => {
      this.starting = undefined;
    });
    this.starting = begun;
    return await begun;
  }

  private async begin(
    ids: readonly ToolId[],
    by: ToolsActor,
    password?: string,
    asked?: ToolWay,
    step?: 'nix',
  ): Promise<InstallJob> {
    const until = this.pausedUntil();
    if (password !== undefined && until !== undefined) throw new ToolsRefused(PAUSED(until, this.now()));
    const view = await this.deps.read();
    const wanted = TOOL_IDS.filter(id => ids.includes(id));
    const offered = wanted.filter(id => view.tools.some(row => row.id === id));
    if (offered.length === 0) throw new ToolsRefused('None of those tools is offered on this computer.');
    // What Ferretry loads itself (the tunnel's program): as the person, no way, no root, no password. A newer release of it counts too.
    const loads = offered.filter(
      id => this.deps.load !== undefined && view.tools.find(row => row.id === id)?.load !== undefined,
    );
    const missing = offered.filter(
      id => !loads.includes(id) && view.tools.find(row => row.id === id)?.state === 'missing',
    );
    // THE WAY THE PAGE SHOWED. Absent, or Nix does not fit any more: the system's own way, and the job SAYS so. Never a change to root
    // work the page did not name.
    const look = view.nix;
    const nixGear = this.deps.nix;
    if (asked !== undefined) await nixGear?.choose?.(asked).catch(() => undefined);
    let nixState: JobNix | undefined;
    let useNix = false;
    if (asked === 'nix') {
      const carried = nixIdsOf(missing);
      if (carried.length === 0) {
        // Nothing Nix carries is missing: no Nix at all.
      } else if (nixGear === undefined || look === undefined) nixState = { state: 'left-out', why: NO_WAY };
      else if ((await nixGear.dataHome().catch(() => undefined)) === undefined)
        nixState = { state: 'left-out', why: HOME_ELSEWHERE };
      else if (!isPlainPath((await nixGear.dataHome().catch(() => undefined)) ?? ''))
        nixState = { state: 'left-out', why: ODD_HOME };
      else if (nixGear.folderOk !== undefined && !(await nixGear.folderOk().catch(() => false)))
        nixState = { state: 'left-out', why: LEFT_OUT.folder };
      else if (look.there) {
        // Nix was there before us: nothing says "Nix is installing", so the job has no Nix part.
        useNix = true;
      } else if (!look.fits || look.half !== undefined) {
        nixState = { state: 'left-out', why: look.reason ?? LEFT_OUT.half };
      } else if (view.manager !== 'apt' && view.manager !== 'dnf') nixState = { state: 'left-out', why: MAC_NIX };
      else {
        useNix = true;
        nixState = { state: 'waiting' };
      }
    } else if (asked === undefined && nixGear !== undefined && nixIdsOf(missing).length > 0) {
      nixState = { state: 'left-out', why: NO_WAY };
    }
    // A half /nix that is not ours: nothing is pressed for any tool, whatever way the request names; the system's line is by hand.
    const halfByHand = look?.half !== undefined && !look.half.began;
    const carried = useNix ? nixIdsOf(missing) : [];
    // Nix there, but this home cannot use it: what Nix carries is never pressed and never goes to apt/dnf; only the Nix line by hand.
    const homeFound = await nixGear?.dataHome().catch(() => undefined);
    const homeUsable = homeFound !== undefined && isPlainPath(homeFound);
    const byHandNix: readonly ToolId[] =
      look?.there === true && !useNix && (nixGear === undefined || !homeUsable || nixState?.state === 'left-out')
        ? nixIdsOf(missing)
        : [];
    // What root gets: the tools the system manager carries (everything when Nix is left out), and Nix itself when it must be installed.
    const needsInstall = useNix && look?.there !== true;
    const rootIds = missing.filter(
      id =>
        !halfByHand && !carried.includes(id) && !byHandNix.includes(id) && commandOf(view.manager, id) !== undefined,
    );
    const rootWork = needsInstall || rootIds.length > 0;
    const privilege =
      rootWork && needsRoot(view.manager) ? await this.deps.privilege().catch((): Privilege => 'unknown') : 'root';
    // A password is used ONLY where sudo asks for one: where it asks nothing, or we are root, it is not read at all.
    const usePassword = password !== undefined && rootWork && needsRoot(view.manager) && privilege === 'asks';
    const canRoot = privilege === 'root' || privilege === 'free' || usePassword;
    const job: RunningJob = {
      id: `tools-${this.nextNumber()}`,
      state: 'running',
      ...(asked === undefined ? {} : { way: asked }),
      ...(nixState === undefined ? {} : { nix: nixState }),
      tools: offered.map((id): Mutable => {
        const row = view.tools.find(entry => entry.id === id);
        if (loads.includes(id)) return { id, state: 'waiting' };
        if (row?.state === 'present') return { id, state: 'here' };
        if (row?.state !== 'missing') return { id, state: 'failed', why: COULD_NOT_TELL };
        if (halfByHand) return { id, state: 'failed', why: HALF_BY_HAND, byHand: byHandOf(view.manager, id) };
        if (byHandNix.includes(id)) return { id, state: 'failed', why: NIX_BY_HAND, byHand: byHandOf('nix', id) };
        if (carried.includes(id)) {
          // Through Nix as the person, no root: unless Nix itself still has to be installed (root, so the password).
          const runs = !needsInstall || canRoot;
          return runs
            ? { id, state: 'waiting' }
            : { id, state: 'failed', why: NEEDS_PASSWORD, byHand: byHandOf(view.manager, id) };
        }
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
    if (needsInstall && !canRoot) job.nix = { state: 'left-out', why: NEEDS_PASSWORD };
    const runnable = job.tools.filter(tool => tool.state === 'waiting').map(tool => tool.id);
    await this.record(by, 'succeeded', { step: 'started', tools: offered.join(','), runnable: runnable.length });
    if (runnable.length === 0) {
      job.state = 'finished';
      await this.record(by, 'succeeded', {
        step: 'finished',
        tools: offered.join(','),
        here: job.tools.filter(tool => tool.state === 'here').length,
        failed: job.tools.filter(tool => tool.state === 'failed').length,
      });
      return this.snapshot(job);
    }
    const rootRun = runnable.filter(id => !carried.includes(id) && !loads.includes(id));
    const runNix = runnable.filter(id => carried.includes(id));
    const manager = view.manager;
    // THE FIRST OF TWO PRESSES (`step: 'nix'`): where Nix has to be installed, this press is the root run alone, with the one password;
    // the programs Nix carries and the ones Ferretry loads itself are the next press, which needs no root. Anywhere else it is one press.
    const rootOnly = step === 'nix' && needsInstall && canRoot;
    const plan = {
      manager,
      rootRun,
      runNix,
      loads,
      needsInstall: needsInstall && canRoot,
      privilege,
      usePassword,
      rootOnly,
    };
    void this.go(job, plan, by, password).catch(() => {
      // Whatever the press could not finish is said, never left "waiting" or "installing" behind a finished job.
      if (job.nix?.state === 'installing' || job.nix?.state === 'waiting')
        job.nix = { state: 'left-out', why: LEFT_OUT.installer };
      for (const tool of job.tools) {
        if (tool.state === 'waiting' || tool.state === 'installing') {
          tool.state = 'failed';
          tool.why = COULD_NOT_TELL;
          tool.byHand = byHandOf(plan.manager, tool.id);
        }
      }
      job.state = 'finished';
    });
    return this.snapshot(job);
  }

  /** The press, start to end: the root run (when there is root work), then the person's own programs through Nix. */
  private async go(
    job: RunningJob,
    plan: {
      readonly manager: ToolsView['manager'];
      readonly rootRun: readonly ToolId[];
      readonly runNix: readonly ToolId[];
      /** What Ferretry loads itself, after the rest: another install on this computer does not hold it back. */
      readonly loads: readonly ToolId[];
      readonly needsInstall: boolean;
      readonly privilege: Privilege;
      readonly usePassword: boolean;
      /** Stop after the root run: the rest is the next press. */
      readonly rootOnly: boolean;
    },
    by: ToolsActor,
    password?: string,
  ): Promise<void> {
    const gear = this.deps.nix;
    const { manager, privilege, usePassword } = plan;
    let nixReady = !plan.needsInstall && plan.runNix.length > 0;
    let busy = false;
    let began = false;
    // Root: Nix itself (when it is not there) and/or the system manager's tools. The installer is downloaded AS THE PERSON first.
    if (plan.needsInstall || plan.rootRun.length > 0) {
      let downloaded: { readonly path: string; readonly installer: NixInstaller } | undefined;
      let script: string | undefined;
      if (plan.needsInstall && gear !== undefined && (manager === 'apt' || manager === 'dnf')) {
        downloaded = await gear.download().catch(() => undefined);
        if (downloaded === undefined) job.nix = { state: 'left-out', why: DOWNLOAD };
        else {
          await gear.note('began').catch(() => undefined);
          job.nix = { state: 'installing' };
        }
      }
      const tryNix = downloaded !== undefined && (manager === 'apt' || manager === 'dnf');
      const rootIds = tryNix
        ? [...plan.rootRun, ...plan.runNix]
        : [...plan.rootRun, ...(plan.needsInstall ? plan.runNix : [])];
      if (tryNix && (manager === 'apt' || manager === 'dnf') && downloaded !== undefined) {
        script = rootScriptFor({
          manager,
          ids: rootIds,
          nix: true,
          downloaded: downloaded.path,
          installer: downloaded.installer,
        });
      } else {
        script = scriptFor(manager, rootIds);
      }
      if (script !== undefined) {
        // Already root, or Homebrew (runs as the person): the script runs as it is. Otherwise `sudo -n` (no password asked: it said yes).
        const direct = !needsRoot(manager) || privilege === 'root';
        const args = direct
          ? ['-c', script]
          : usePassword
            ? ['-k', '-S', '-p', '', '--', '/bin/sh', '-c', script]
            : ['-n', '-k', '--', '/bin/sh', '-c', script];
        const stdin = usePassword && password !== undefined ? new TextEncoder().encode(`${password}\n`) : undefined;
        const outcome = await this.step(
          job,
          manager,
          rootIds,
          direct ? '/bin/sh' : (this.deps.sudo ?? SUDO_FILE),
          args,
          stdin,
          plan.runNix,
        );
        began = outcome.began;
        busy = outcome.busy;
        if (outcome.nix?.state === 'ready') nixReady = true;
        if (outcome.nix !== undefined) job.nix = outcome.nix;
        else if (job.nix?.state === 'installing') job.nix = { state: 'left-out', why: LEFT_OUT.installer };
        // A run that never reached sudo's yes says nothing of Nix: it did not run.
        if (!outcome.began && outcome.nix === undefined) delete job.nix;
        if (nixReady) await gear?.note('done').catch(() => undefined);
        // The file is kept when the run never began (a wrong password): the next try does not download it again.
        if (downloaded !== undefined && outcome.began) await gear?.cleanup().catch(() => undefined);
      }
    }
    // The first press ends here when Nix is in: the programs it carries and the ones Ferretry loads are left for the next press (their
    // rows leave this job). When Nix did not come, the same root run already took them by the system's manager, and they are read below.
    if (plan.rootOnly && nixReady && !busy)
      job.tools = job.tools.filter(tool => !plan.runNix.includes(tool.id) && !plan.loads.includes(tool.id));
    else if (plan.rootOnly) job.tools = job.tools.filter(tool => !plan.loads.includes(tool.id));
    if (busy) {
      for (const tool of job.tools) {
        if (!plan.loads.includes(tool.id) && (tool.state === 'waiting' || tool.state === 'installing')) {
          tool.state = 'failed';
          tool.why = BUSY;
          tool.byHand = byHandOf(manager, tool.id);
        }
      }
      delete job.nix;
    } else if (nixReady && gear !== undefined && plan.runNix.length > 0 && !plan.rootOnly) {
      await this.personStep(job, gear, plan.runNix, manager);
    }
    for (const tool of job.tools.filter(entry => plan.loads.includes(entry.id))) {
      // "Nothing was changed" is said of a refused password, so nothing else of that press goes on either; "Try again" sends it all.
      if (job.refused !== undefined) {
        tool.state = 'failed';
        tool.why = WRONG_PASSWORD;
        continue;
      }
      tool.state = 'installing';
      const done = await this.deps.load?.(tool.id).catch(() => undefined);
      tool.state = done?.installed === true ? 'here' : 'failed';
      if (done?.installed !== true) tool.why = done?.sentence ?? COULD_NOT_TELL;
    }
    // Whatever is still unsettled is read once more, at the end.
    await this.settleAll(job, manager, began);
    job.state = 'finished';
    const here = job.tools.filter(tool => tool.state === 'here').map(tool => tool.id);
    const failed = job.tools.filter(tool => tool.state === 'failed').map(tool => tool.id);
    await this.record(by, failed.length === 0 ? 'succeeded' : 'failed', {
      step: 'finished',
      here: here.join(','),
      failed: failed.join(','),
    });
  }

  /** The person's own programs through Nix: no root. The link is switched ONLY when every program answered. */
  private async personStep(
    job: RunningJob,
    gear: NonNullable<ToolsInstallDeps['nix']>,
    ids: readonly ToolId[],
    manager: ToolsView['manager'],
  ): Promise<void> {
    const home = await gear.dataHome();
    const script = home === undefined ? undefined : personScriptFor(home, ids);
    if (script === undefined) return;
    const outcome = await this.step(job, manager, ids, '/bin/sh', ['-c', script], undefined, ids, true);
    const answered = ids.filter(id => outcome.answers.has(id));
    // The link is switched when tmux answers (no ferret starts without it): one program that does not come keeps only ITSELF off the path.
    const mustAnswer = ids.includes('tmux') ? outcome.answers.has('tmux') : answered.length > 0;
    const moved = outcome.built && mustAnswer ? await gear.switchLink().catch((): 'failed' => 'failed') : 'failed';
    const switched = moved === 'moved';
    if (switched && answered.includes('fonts')) await gear.fontsLink().catch(() => undefined);
    // The ones that did not answer (or all, when the link could not be switched) are not on the search path.
    for (const tool of job.tools) {
      if (switched && outcome.answers.has(tool.id)) continue;
      if (ids.includes(tool.id) && (tool.state === 'waiting' || tool.state === 'installing')) {
        tool.state = 'failed';
        tool.why = outcome.nix?.state === 'left-out' ? outcome.nix.why : moved === 'lost' ? LINK_LOST : NOT_ANSWERED;
        tool.byHand = byHandOf(manager, tool.id);
      }
    }
  }

  private async settleAll(job: RunningJob, manager: ToolsView['manager'], began: boolean): Promise<void> {
    for (const tool of job.tools) {
      if (tool.state === 'here' || tool.state === 'failed') continue;
      const view = await this.deps.read().catch(() => undefined);
      const row = view?.tools.find(entry => entry.id === tool.id);
      if (row?.state === 'present') {
        tool.state = 'here';
        continue;
      }
      const tried = tool.state === 'installing';
      tool.state = 'failed';
      const why =
        row === undefined || row.state === 'unknown'
          ? COULD_NOT_TELL
          : tried
            ? STILL_MISSING
            : began
              ? STOPPED_BEFORE
              : job.refused === 'wrong-password' || job.refused === 'paused'
                ? WRONG_PASSWORD
                : SUDO_REFUSED;
      if (why !== undefined) tool.why = why;
      tool.byHand = byHandOf(manager, tool.id);
    }
  }

  /**
   * Runs ONE child and reads its markers. Progress only: a tool is "here" when the machine is read again and has it. Tools in
   * `deferred` (the ones through Nix) are not settled by their markers: they are not on the search path until the link is switched.
   */
  private async step(
    job: RunningJob,
    manager: ToolsView['manager'],
    ids: readonly ToolId[],
    program: string,
    args: readonly string[],
    stdin: Uint8Array | undefined,
    deferred: readonly ToolId[],
    person = false,
  ): Promise<{
    began: boolean;
    busy: boolean;
    said: string;
    nix?: JobNix;
    built: boolean;
    answers: ReadonlySet<ToolId>;
  }> {
    const toolOf = (id: string): Mutable | undefined => job.tools.find(tool => tool.id === id);
    let began = false;
    let busy = false;
    let built = false;
    let said = '';
    let nix: JobNix | undefined;
    const answers = new Set<ToolId>();
    let settling: Promise<void> = Promise.resolve();
    const settle = (id: ToolId, final: boolean): void => {
      if (deferred.includes(id) && !final) return;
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
        if (deferred.includes(id)) return; // settled after the link is switched, by `personStep` and `settleAll`
        const tried = tool.state === 'installing';
        tool.state = 'failed';
        const why =
          row === undefined || row.state === 'unknown'
            ? COULD_NOT_TELL
            : tried
              ? STILL_MISSING
              : busy
                ? BUSY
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
        if (line === '@@busy') busy = true;
        if (line === '@@built') built = true;
        const [marker, id, third] = line.split(' ');
        if (marker === '@@nix' && id === 'ready') nix = { state: 'ready' };
        else if (marker === '@@nix' && id === 'left-out')
          nix = { state: 'left-out', why: isLeftOutWord(third) ? LEFT_OUT[third] : LEFT_OUT.installer };
        if (marker === '@@answers' && id !== undefined && TOOL_IDS.some(known => known === id))
          answers.add(id as ToolId);
        const tool = id === undefined ? undefined : toolOf(id);
        if (tool === undefined) return;
        if (marker === '@@start' && tool.state === 'waiting') tool.state = 'installing';
        else if (marker === '@@ok' || marker === '@@failed') {
          if (tool.state === 'waiting') tool.state = 'installing';
          if (marker === '@@failed' && person && deferred.includes(tool.id)) {
            tool.state = 'failed';
            // A program that does not come with "build nothing" has not been fetched: the cache could not be reached (or was too slow).
            tool.why = TIMED_OUT;
            tool.byHand = byHandOf(manager, tool.id);
            return;
          }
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
    // A password that was given is counted BEFORE the last look, so a refused press says "not accepted" and not "refused".
    if (stdin !== undefined) this.countPassword(job, began, said);
    for (const id of ids) if (!deferred.includes(id)) settle(id, true);
    await settling;
    return { began, busy, said, built, answers, ...(nix === undefined ? {} : { nix }) };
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
