import type { ChildEnvironment, FencedPath, FerretId, SpawnPort } from '@ferretry/kernel/contract';
import { err, ok, type Result } from '@ferretry/std';
import { MANAGER_ENVIRONMENT_NAMES } from '../../lib/cgroups/scope.ts';
import { tmuxStartDirectory } from '../../lib/tmux/format-escape.ts';
import { scriptLine } from '../../lib/tmux/script.ts';
import type { TmuxCommandPort } from '../../lib/tmux/contracts.ts';
import { TMUX_PROGRAM } from './kernel-tmux-process.ts';

/** A plain environment name: the one test every launch applies to the names it carries. */
export const ENVIRONMENT_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/** A pane id as tmux prints one. */
const PANE_ID = /^%(?:0|[1-9][0-9]*)$/u;

/**
 * The two names a pane's `systemd-run --user --scope` (the ferret-limits wrapper) finds the user manager by. The kernel gives them,
 * and only them, to every `tmux` client it spawns, so a server this daemon starts already has them. They are ALSO copied into each
 * new session from the launching client and kept in the server's `update-environment` afterwards, because a server started by an
 * older build has neither and lives on across a daemon update. Neither is a secret.
 */
export const PANE_MANAGER_NAMES: readonly string[] = MANAGER_ENVIRONMENT_NAMES;

export interface ServerLaunch {
  readonly ferret: FerretId;
  /** The exact session name (the caller validated it). */
  readonly session: string;
  /** The launching client's working folder. */
  readonly cwd: FencedPath;
  /** `new-session -c`: tmux expands `#(...)` in it, so it is escaped here. */
  readonly startDirectory: string;
  readonly command: readonly [string, ...string[]];
  /** The ferret's environment: the values are opened inside the kernel's spawn adapter, never here. */
  readonly env: ChildEnvironment;
  /** `env.names`, already tested against {@link ENVIRONMENT_NAME}. */
  readonly names: readonly string[];
  /** A subset of `names` removed from the session's environment once the pane has copied them. */
  readonly scrub: readonly string[];
  /** Runs after the server answered and before the script is sent (the runner records its launch scope here). */
  readonly prepare?: () => Promise<void>;
}

export interface ServerLaunched {
  readonly paneId: string;
  /** The pane's pid, as tmux printed it. */
  readonly pid: string;
}

/** What the daemon's launches share: the ONE queue and the dance that borrows the tmux SERVER's `update-environment` for one client. */
export interface ServerLauncher {
  launch(request: ServerLaunch): Promise<Result<ServerLaunched, 'unavailable' | 'failed'>>;
}

export interface TmuxServerLauncherOptions {
  readonly tmux: TmuxCommandPort;
  readonly spawn: SpawnPort;
  readonly socketPath: string;
  /**
   * Where a bare program name is on the DAEMON's own PATH: a launch hands the tmux client the ferret's environment, and a program
   * name is found on THAT environment's PATH, so the client is started by the path found here. Absent: the bare name.
   */
  readonly locate?: (name: string) => Promise<string | undefined>;
}

/**
 * `update-environment` is an option of the whole tmux SERVER, set and put back inside one launch. Two launches at once (a Claude
 * ferret and a held one) would mix: the second would copy the first's names from its own client, or put back a list that already
 * holds them. So EVERY launch of this daemon goes through ONE instance of this class and its ONE queue.
 *
 * What a launch does, in one tmux client (a server with no session exits at once, so a bare `start-server` would not outlive the
 * call): the server is started without any ferret's handle (it never holds a value in its own environment); `exit-empty` is read and
 * turned off, and `update-environment` read; then ONE script runs with the ferret's environment on the client: the option is set to
 * the server's list plus this launch's names, the session is made (the pane copies the client's values at fork), the scrubbed
 * names are removed from the SESSION, and the option and `exit-empty` are put back. A failed launch puts both back from a client
 * that holds no values.
 */
export class TmuxServerLauncher implements ServerLauncher {
  #queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: TmuxServerLauncherOptions) {}

  launch(request: ServerLaunch): Promise<Result<ServerLaunched, 'unavailable' | 'failed'>> {
    const run = this.#queue.then(async () => await this.#launch(request));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #launch(request: ServerLaunch): Promise<Result<ServerLaunched, 'unavailable' | 'failed'>> {
    const { tmux } = this.options;
    const { session, names } = request;
    const before = await tmux.execute([
      'start-server',
      ';',
      'show-options',
      '-sv',
      'exit-empty',
      ';',
      'set-option',
      '-s',
      'exit-empty',
      'off',
      ';',
      'show-options',
      '-gv',
      'update-environment',
    ]);
    if (before.code !== 0) return err('unavailable');
    const [exitEmptyLine = '', ...optionLines] = before.stdout.split('\n');
    const exitEmpty = exitEmptyLine.trim() === 'off' ? 'off' : 'on';
    const read = optionLines
      .join('\n')
      .split(/\s+/u)
      .map(name => name.trim())
      .filter(name => name !== '');
    // What is put back: the server's own list plus the manager names, so a later session (an agent terminal or job, whose client
    // carries them too) is given them as well. Only the launch's OWN names are ever taken out again.
    const kept = [...read, ...PANE_MANAGER_NAMES.filter(name => !read.includes(name))];
    await request.prepare?.();
    const script = [
      scriptLine(['set-option', '-g', 'update-environment', [...kept, ...names].join(' ')]),
      scriptLine([
        'new-session',
        '-d',
        '-P',
        '-F',
        '#{pane_id}|#{pane_pid}',
        '-s',
        session,
        '-c',
        tmuxStartDirectory(request.startDirectory),
        '--',
        ...request.command,
      ]),
      // The pane has copied its environment at fork: what the launch says must not outlive that is removed from the SESSION now.
      ...request.scrub.map(name => scriptLine(['set-environment', '-t', `=${session}`, '-u', name])),
      scriptLine(['set-option', '-g', 'update-environment', kept.join(' ')]),
      scriptLine(['set-option', '-s', 'exit-empty', exitEmpty]),
    ].join('');
    const program = (await this.options.locate?.(TMUX_PROGRAM).catch(() => undefined)) ?? TMUX_PROGRAM;
    const created = await this.options.spawn.run(program, ['-u', '-S', this.options.socketPath, 'source-file', '-'], {
      stdin: script,
      env: request.env,
      cwd: request.cwd,
      forFerret: request.ferret,
    });
    const [paneId = '', pid = ''] = created.stdout.trim().split('|');
    if (created.exitCode !== 0 || !PANE_ID.test(paneId)) {
      // Whatever the script did, the option is put back from a client that holds no values.
      await tmux.execute([
        'set-option',
        '-g',
        'update-environment',
        kept.join(' '),
        ';',
        'set-option',
        '-s',
        'exit-empty',
        exitEmpty,
      ]);
      return err('failed');
    }
    return ok({ paneId, pid });
  }
}
