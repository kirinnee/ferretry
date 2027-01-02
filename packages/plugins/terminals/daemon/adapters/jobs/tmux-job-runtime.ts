import { TERMINAL_NAME_ENV } from '@ferretry/core-ferrets/contract';
import type { LoginShellPort } from '../../lib/terminal/login-shell.ts';
import type { TmuxCommandPort, TmuxCommandResult } from '../../lib/tmux/contracts.ts';
import { executeThroughServerExit } from '../../lib/tmux/server-race.ts';
import { isTmuxServerAbsent } from '../../lib/tmux/server-absent.ts';
import type { JobRuntimePort, RunningJob } from '../../lib/jobs/contracts.ts';
import {
  JOB_ID_OPTION,
  JOB_OWNER_OPTION,
  JOB_TMUX_PREFIX,
  jobPaneArgv,
  jobTmuxSessionName,
} from '../../lib/jobs/policy.ts';
import { NO_OWN_KILL, type OwnKillPath } from '../../lib/terminal/own-kill-path.ts';
import type { AgentEnvironment, OpenEnvironment, TerminalLimiter } from '../terminal/tmux-terminal-runtime.ts';

const SEPARATOR = '\t';

export class JobRuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JobRuntimeError';
  }
}

/**
 * The keeper: each job is a tmux session of its own on the daemon-owned server (the same server and the same limits scope as a
 * terminal — this reuses the terminal runtime's ports, it does not fork them). The session is marked on itself
 * (`@fy_job_owner`, `@fy_job_id`), so the tmux server — which outlives the daemon — is the only memory a restart needs.
 * It runs the wrapper script directly (no interactive shell): when the wrapper exits, the pane and the session close.
 */
export class TmuxJobRuntime implements JobRuntimePort {
  constructor(
    private readonly tmux: TmuxCommandPort,
    private readonly loginShell: LoginShellPort,
    /** The same limiter terminals use; applied to a job an agent started. */
    private readonly limits?: TerminalLimiter,
    private readonly environment: OpenEnvironment = () => ({}),
    private readonly pause: (ms: number) => Promise<void> = async ms =>
      await new Promise(resolve => setTimeout(resolve, ms)),
    /** Added over {@link environment} for a job an AGENT started (`limited`), and for no other. */
    private readonly agentEnvironment: AgentEnvironment = async () => ({}),
    /** Ferretry's own `pkill` and `killall` first on the `PATH` of a limited job (an agent's); never refuses a start. */
    private readonly ownKill: OwnKillPath = NO_OWN_KILL,
    /** A job's own name: a start in it is a start of whoever started the job (docs/pack-mode.md). */
    private readonly nameOf?: (owner: string, id: string) => string,
  ) {}

  async start(input: Parameters<JobRuntimePort['start']>[0]): Promise<RunningJob> {
    const tmuxSession = jobTmuxSessionName(input.owner, input.id);
    const exact = `=${tmuxSession}`;
    const shell = await this.loginShell.shell();
    // The proxy's environment first: the marked-secrets snapshot is the last thing waited on before tmux is asked.
    const agent = input.limited ? await this.agentEnvironment() : {};
    const folder = input.limited ? await this.ownKill.ask() : undefined;
    const own = Object.entries(this.ownKill.functions(folder)).map(([name, value]) => `${name}=${value}`);
    // The pairs are handed to the wrapper as words: its `/bin/sh` (dash) would drop them from an environment.
    const wrapper = jobPaneArgv({
      dir: input.dir,
      shell,
      command: input.command,
      cwd: input.cwd,
      ...(own[0] === undefined || own[1] === undefined ? {} : { ownKill: [own[0], own[1]] as const }),
    });
    const argv =
      input.limited && this.limits !== undefined
        ? await this.limits.command(input.owner, wrapper, { terminal: true })
        : ((await this.limits?.personCommand?.(wrapper)) ?? wrapper);
    const base = { ...(await this.environment()), ...agent };
    const environment = {
      ...this.ownKill.into(folder, base),
      ...(this.nameOf === undefined ? {} : { [TERMINAL_NAME_ENV]: this.nameOf(input.owner, input.id) }),
    };
    const result = await this.tmux.execute([
      'new-session',
      '-d',
      '-s',
      tmuxSession,
      // Never the person's folder: tmux expands `#(…)` in -c, so a folder named `#(cmd)` would run cmd. The wrapper cds.
      '-c',
      '/',
      '-x',
      '200',
      '-y',
      '50',
      ...Object.entries(environment).flatMap(([name, value]) => ['-e', `${name}=${value}`]),
      ...argv,
      ';',
      'set-option',
      '-t',
      tmuxSession,
      JOB_OWNER_OPTION,
      input.owner,
      ';',
      'set-option',
      '-t',
      tmuxSession,
      JOB_ID_OPTION,
      input.id,
    ]);
    if (result.code !== 0) {
      await this.tmux.execute(['kill-session', '-t', exact]).catch(() => undefined);
      throw new JobRuntimeError(`could not start the job: ${result.stderr.trim() || 'tmux command failed'}`);
    }
    return { owner: input.owner, id: input.id, tmuxSession };
  }

  async list(): Promise<readonly RunningJob[]> {
    const result = await this.listSessions();
    if (result.code !== 0) {
      if (isTmuxServerAbsent(result.stderr) || /no sessions/iu.test(result.stderr)) return [];
      throw new JobRuntimeError(`could not list jobs: ${result.stderr.trim() || 'tmux command failed'}`);
    }
    const jobs: RunningJob[] = [];
    for (const line of result.stdout.split('\n')) {
      const [tmuxSession = '', owner = '', id = ''] = line.split(SEPARATOR);
      if (!tmuxSession.startsWith(JOB_TMUX_PREFIX) || owner === '' || !/^[a-f0-9]{12}$/u.test(id)) continue;
      jobs.push({ owner, id, tmuxSession });
    }
    return jobs;
  }

  /** The last job ending can make the server exit as the listing asks: see {@link executeThroughServerExit}. */
  private async listSessions(): Promise<TmuxCommandResult> {
    return await executeThroughServerExit(
      this.tmux,
      ['list-sessions', '-F', ['#{session_name}', `#{${JOB_OWNER_OPTION}}`, `#{${JOB_ID_OPTION}}`].join(SEPARATOR)],
      this.pause,
    );
  }

  async kill(job: RunningJob): Promise<void> {
    const result = await this.tmux.execute(['kill-session', '-t', `=${job.tmuxSession}`]);
    if (result.code !== 0 && !/can't find session/iu.test(result.stderr) && !isTmuxServerAbsent(result.stderr))
      throw new JobRuntimeError(`could not close the job: ${result.stderr.trim()}`);
  }
}
