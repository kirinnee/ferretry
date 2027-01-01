import { TERMINAL_NAME_ENV } from '@ferretry/core-ferrets/contract';
import type { TerminalSize } from '../../../contract/index.ts';
import type { TerminalRecord, TerminalRuntimePort } from '../../lib/terminal/contracts.ts';
import type { LoginShellPort } from '../../lib/terminal/login-shell.ts';
import { NO_OWN_KILL, type OwnKillPath } from '../../lib/terminal/own-kill-path.ts';
import { decodeTerminalOpener, encodeTerminalOpener } from '../../lib/terminal/ownership.ts';
import { parseTerminalCapture, type TerminalCapture } from '../../lib/terminal/redraw.ts';
import {
  hexInputChunks,
  TERMINAL_OWNER_OPTION,
  terminalPaneTarget,
  terminalTmuxSessionName,
} from '../../lib/terminal/runtime-policy.ts';
import type { TmuxCommandPort } from '../../lib/tmux/contracts.ts';
import { tmuxStartDirectory } from '../../lib/tmux/format-escape.ts';
import { isTmuxServerAbsent } from '../../lib/tmux/server-absent.ts';
import { executeThroughServerExit } from '../../lib/tmux/server-race.ts';
import { processMayExist, realpath } from '../host/fs.ts';

const ID_OPTION = '@fy_terminal_id';
const TITLE_OPTION = '@fy_terminal_title';
const CREATED_OPTION = '@fy_terminal_created';
const ROOT_OPTION = '@fy_terminal_root';
/**
 * Ownership rides on the PANE, not in daemon memory or a side file. That is what
 * makes it durable in the sense #34 asks for: it survives a daemon restart and a
 * redeploy, and it disappears exactly when the shell it describes does. A pane
 * that predates this option simply answers with the empty string, which decodes
 * to no opener at all.
 */
const OPENED_BY_OPTION = '@fy_terminal_opened_by';
/** The terminal's human name (`dev`), on the pane for the same reason as its owner: it lives exactly
 *  as long as the shell it names, and survives a daemon restart. */
const NAME_OPTION = '@fy_terminal_name';
/** The computer a {@link BridgePane} stands on. */
const ON_OPTION = '@fy_terminal_on';
/** The shell runs this in place of itself. */
const ENDS_AT_ONCE = 'exec true';
const SEPARATOR = '\t';

export class TerminalRuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TerminalRuntimeError';
  }
}

function number(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function failure(message: string, stderr: string): TerminalRuntimeError {
  return new TerminalRuntimeError(`${message}: ${stderr.trim() || 'tmux command failed'}`);
}

function isRecordId(value: string): boolean {
  return /^[a-f0-9]{12}$/u.test(value);
}

/**
 * Puts a shell an agent opened inside the same limits as the ferret that opened it.
 *
 * A terminal is a separate tmux session on the daemon-owned server, so it is NOT inside the harness's scope: the
 * heaviest work a ferret does (`bun test`, a build) runs here, and without this it ran outside every cap.
 */
export interface TerminalLimiter {
  command(sessionId: string, command: readonly string[], kind: { readonly terminal: true }): Promise<readonly string[]>;
  /** A person's own shell: no limit, only its place in the end order (after the ferrets, before the daemon). */
  personCommand?(command: readonly string[]): Promise<readonly string[]>;
}

/**
 * What a process an AGENT starts must also carry (today: the machine proxy's environment while the owner's switch routes
 * ferrets). Asked afresh at every open, only for an agent-opened terminal or job: the owner's own shell is the person's,
 * and the switch's scope is `ferrets`. It rejects when the launch cannot be routed; the open then fails, never starting a
 * shell around the proxy.
 */
export type AgentEnvironment = () => Promise<Readonly<Record<string, string>>>;

/**
 * What EVERY terminal and job opens with, whoever opened it: asked afresh at every open (never cached), and it may be
 * asynchronous because the Vault's marked secrets ("In every terminal") are opened for that one open. It rejects when the
 * environment cannot be built, and the open then fails with that sentence, never starting a shell without it.
 */
export type OpenEnvironment = () => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>;

/** tmux-backed independent shell terminals over the daemon's injected private socket. */
export class TmuxTerminalRuntime implements TerminalRuntimePort {
  private readonly knownSessions = new Map<string, readonly (number | undefined)[]>();
  constructor(
    private readonly tmux: TmuxCommandPort,
    private readonly now: () => number,
    /** The owner's own shell, which every terminal runs as a login shell so their rc files load. */
    private readonly loginShell: LoginShellPort,
    /**
     * Applied to a terminal an AGENT opened and to no other. Who opened it is what the daemon DERIVED from the
     * credential and the tool route (`lib/terminal/ownership.ts`), recorded on the pane — never anything the
     * request body or the agent said — and the owner's own terminals (opened from the app, `local`/`human`) stay
     * outside, because they are the person's shell and not the fleet's work.
     */
    private readonly limits?: TerminalLimiter,
    /**
     * The owner's configured terminal environment, asked afresh at every open (never cached). Every terminal gets it,
     * whoever opened it. Each entry is passed as `new-session -e NAME=value`: argv, never a shell string.
     */
    private readonly environment: OpenEnvironment = () => ({}),
    /** Added over {@link environment} for a terminal an AGENT opened, and for no other (see {@link AgentEnvironment}). */
    private readonly agentEnvironment: AgentEnvironment = async () => ({}),
    /** Waits between the asks of a listing that met the server exiting ({@link executeThroughServerExit}); a test passes its own. */
    private readonly pause: (ms: number) => Promise<void> = async ms =>
      await new Promise(resolve => setTimeout(resolve, ms)),
    /** Ferretry's own `pkill` and `killall` first on the `PATH` of what an AGENT opened (never of the person's own); never refuses an open. */
    private readonly ownKill: OwnKillPath = NO_OWN_KILL,
    /** A terminal's own name, never a ferret's: whose hand it is in is looked up when a start is typed in it (docs/pack-mode.md). */
    private readonly nameOf?: (owner: string, id: string) => string,
  ) {}

  /** Destructive evidence: never turn an unreachable (possibly moved) socket into an empty server. */
  async roots(): Promise<readonly string[]> {
    const result = await this.tmux.execute([
      'list-panes',
      '-a',
      '-F',
      '#{session_name}\t#{pane_pid}\t#{pane_current_path}',
    ]);
    if (result.code !== 0) {
      // Only an explicit absent endpoint AND no remembered live session proves an empty host.
      const absent = /^(?:no server running on .+|error connecting to .+ \(No such file or directory\))\s*$/u.test(
        result.stderr,
      );
      const alive = absent
        ? await Promise.all(
            [...this.knownSessions.values()].flat().map(async pid => pid === undefined || (await processMayExist(pid))),
          )
        : [true];
      if (absent && !alive.some(Boolean)) {
        this.knownSessions.clear();
        return [];
      }
      throw failure('could not read live pane directories', result.stderr);
    }
    const panes = result.stdout === '' ? [] : result.stdout.replace(/\n$/u, '').split('\n');
    const sessions = new Map<string, (number | undefined)[]>();
    const roots = await Promise.all(
      panes.map(async pane => {
        const tab = pane.indexOf('\t');
        const session = pane.slice(0, tab);
        const end = pane.indexOf('\t', tab + 1);
        const pid = Number(pane.slice(tab + 1, end));
        const directory = pane.slice(end + 1);
        if (tab <= 0 || end <= tab || !directory.startsWith('/'))
          throw new TerminalRuntimeError('a live pane directory is unreadable');
        sessions.set(session, [
          ...(sessions.get(session) ?? []),
          Number.isSafeInteger(pid) && pid > 0 ? pid : undefined,
        ]);
        return await realpath(directory);
      }),
    );
    this.knownSessions.clear();
    for (const [session, pids] of sessions) this.knownSessions.set(session, pids);
    return roots;
  }

  async list(): Promise<readonly TerminalRecord[]> {
    const format = [
      '#{session_name}',
      `#{${TERMINAL_OWNER_OPTION}}`,
      `#{${ID_OPTION}}`,
      `#{${TITLE_OPTION}}`,
      `#{${CREATED_OPTION}}`,
      `#{${ROOT_OPTION}}`,
      `#{${OPENED_BY_OPTION}}`,
      `#{${NAME_OPTION}}`,
      `#{${ON_OPTION}}`,
      '#{session_activity}',
      '#{window_width}',
      '#{window_height}',
      '#{pane_id}',
      '#{pane_pid}',
      '#{pane_current_command}',
      '#{pane_dead}',
    ].join(SEPARATOR);
    const result = await executeThroughServerExit(this.tmux, ['list-sessions', '-F', format], this.pause);
    if (result.code !== 0) {
      // No server and a server with nothing in it are the same answer: there are no terminals.
      if (isTmuxServerAbsent(result.stderr) || /no sessions/iu.test(result.stderr)) return [];
      throw failure('could not list terminal sessions', result.stderr);
    }
    const records: TerminalRecord[] = [];
    for (const line of result.stdout.split('\n')) {
      if (!line) continue;
      const [
        tmuxSession = '',
        ownerId = '',
        id = '',
        title = '',
        created = '',
        root = '',
        openedBy = '',
        name = '',
        on = '',
        activity = '',
        cols = '',
        rows = '',
        paneId = '',
        panePid = '',
        command = '',
        dead = '',
      ] = line.split(SEPARATOR);
      const parsedCreatedAtMs = Date.parse(created);
      // An unreadable or unwritten opener contributes no key at all, so the view
      // reports "unrecorded" rather than a class this build invented for it.
      const opener = decodeTerminalOpener(openedBy);
      const createdAtMs = Number.isFinite(parsedCreatedAtMs) ? parsedCreatedAtMs : this.now();
      const record: TerminalRecord = {
        id,
        ownerId,
        title,
        root,
        tmuxSession,
        createdAtMs,
        // THE TWO CLOCKS DISAGREE ON PRECISION, so the later one is not always
        // the larger number. Creation is our own ISO stamp, written to the pane
        // in MILLISECONDS; activity is tmux's `#{session_activity}`, a UNIX time
        // in WHOLE SECONDS. A terminal opened at …:19.997 that has not been
        // typed into since therefore reports activity at …:19.000 — earlier than
        // its own creation — and the protocol refuses that listing outright, so
        // one freshly opened shell made `GET …/terminals` unparseable for every
        // reader of it: the composer's `%` menu, which never opened and re-asked
        // on every keystroke because a rejected answer is never cached, and the
        // terminal pane beside it. Clamping here rather than relaxing the schema
        // keeps monotonicity a property of the record, which is what every
        // consumer already reads it as; the lost sub-second is tmux's own
        // resolution and was never ours to report.
        lastActivityAtMs: Math.max(createdAtMs, number(activity, this.now() / 1_000) * 1_000),
        cols: Math.max(1, Math.trunc(number(cols, 100))),
        rows: Math.max(1, Math.trunc(number(rows, 30))),
        ...(opener === undefined ? {} : { openedBy: opener }),
        ...(name === '' ? {} : { name }),
        ...(on === '' ? {} : { on }),
        ...(/^%(?:0|[1-9][0-9]*)$/u.test(paneId) ? { paneId } : {}),
        ...(command === '' ? {} : { foreground: command }),
      };
      if (!tmuxSession.startsWith('fy-webterm-') || !isRecordId(id) || !ownerId || !root.startsWith('/')) continue;
      if (dead === '1') {
        // A shell that exited while tmux kept its pane (`remain-on-exit`) is an ended terminal, not a running one —
        // and tmux would keep that dead session forever, so it is killed here, where it is first noticed: a close
        // or a clear can no longer find it once it is not listed. A kill tmux refuses is retried by the next listing.
        const killed = await this.tmux.execute(['kill-session', '-t', tmuxSession]).catch(() => undefined);
        if (killed?.code === 0 || /can't find session/iu.test(killed?.stderr ?? ''))
          this.knownSessions.delete(tmuxSession);
        continue;
      }
      const pid = Number(panePid);
      this.knownSessions.set(tmuxSession, [
        ...new Set([
          ...(this.knownSessions.get(tmuxSession) ?? []),
          Number.isSafeInteger(pid) && pid > 0 ? pid : undefined,
        ]),
      ]);
      records.push(record);
    }
    return records;
  }

  /** What a shell of this computer opens with. A pane that stands on another computer has none of it, its own name neither. */
  private async shellEnvironment({
    ownerId,
    id,
    openedBy,
  }: Parameters<TerminalRuntimePort['create']>[0]): Promise<Readonly<Record<string, string>>> {
    // The proxy's environment first, so the snapshot with the marked secrets is the LAST thing waited on before tmux is
    // asked: a secret limit saved while the forwarder starts still counts (docs/secrets.md › In every terminal).
    const agent = openedBy?.by === 'agent' ? await this.agentEnvironment() : {};
    const folder = openedBy?.by === 'agent' ? await this.ownKill.ask() : undefined;
    const base = { ...(await this.environment()), ...agent };
    // The two bash functions ride in the pane's environment: the login shell below is started by tmux itself, with no /bin/sh in between.
    return {
      ...this.ownKill.into(folder, base),
      ...this.ownKill.functions(folder),
      ...(this.nameOf === undefined ? {} : { [TERMINAL_NAME_ENV]: this.nameOf(ownerId, id) }),
    };
  }

  async create(input: Parameters<TerminalRuntimePort['create']>[0]): Promise<TerminalRecord> {
    const createdAtMs = this.now();
    const tmuxSession = terminalTmuxSessionName(input.ownerId, input.id);
    const { bridge } = input;
    const command = bridge?.argv ?? [await this.loginShell.shell(), '-l'];
    // The credential's opener determines caps and exemptions, even when the target is another session.
    const argv =
      input.openedBy?.by === 'agent' && this.limits !== undefined
        ? await this.limits.command(input.openedBy.sessionId, command, { terminal: true })
        : ((await this.limits?.personCommand?.(command)) ?? command);
    const environment = bridge?.environment ?? (await this.shellEnvironment(input));
    const result = await this.tmux.execute([
      'new-session',
      '-d',
      '-P',
      '-F',
      '#{pane_pid}',
      '-s',
      tmuxSession,
      '-c',
      tmuxStartDirectory(input.cwd),
      '-x',
      String(input.size.cols),
      '-y',
      String(input.size.rows),
      ...Object.entries(environment).flatMap(([name, value]) => ['-e', `${name}=${value}`]),
      ...argv,
      ';',
      'set-option',
      '-t',
      tmuxSession,
      TERMINAL_OWNER_OPTION,
      input.ownerId,
      ';',
      'set-option',
      '-t',
      tmuxSession,
      ID_OPTION,
      input.id,
      ';',
      'set-option',
      '-t',
      tmuxSession,
      TITLE_OPTION,
      input.title,
      ';',
      'set-option',
      '-t',
      tmuxSession,
      CREATED_OPTION,
      new Date(createdAtMs).toISOString(),
      ';',
      'set-option',
      '-t',
      tmuxSession,
      ROOT_OPTION,
      input.cwd,
      // Written in the SAME command as the pane it describes: a second round
      // trip could lose the race with a list that is already running, and a
      // terminal that briefly reports no owner is a terminal a reader may type
      // into believing nobody else is there.
      ...(input.openedBy === undefined
        ? []
        : [';', 'set-option', '-t', tmuxSession, OPENED_BY_OPTION, encodeTerminalOpener(input.openedBy)]),
      ...(input.name === undefined ? [] : [';', 'set-option', '-t', tmuxSession, NAME_OPTION, input.name]),
      // A person who joins this session with their own tmux could open a second window in it. It would be a shell of THIS computer under the
      // name of another, so what such a window starts ends at once.
      ...(bridge === undefined
        ? []
        : [
            ';',
            'set-option',
            '-t',
            tmuxSession,
            ON_OPTION,
            bridge.on,
            ';',
            'set-option',
            '-t',
            tmuxSession,
            'default-command',
            ENDS_AT_ONCE,
          ]),
      ';',
      'set-window-option',
      '-t',
      `${tmuxSession}:0`,
      'history-limit',
      '5000',
    ]);
    if (result.code !== 0) {
      await this.tmux.execute(['kill-session', '-t', tmuxSession]).catch(() => undefined);
      throw failure('could not create terminal', result.stderr);
    }
    const pid = Number(result.stdout.trim());
    this.knownSessions.set(tmuxSession, [Number.isSafeInteger(pid) && pid > 0 ? pid : undefined]);
    return {
      id: input.id,
      ownerId: input.ownerId,
      title: input.title,
      root: input.cwd,
      tmuxSession,
      createdAtMs,
      lastActivityAtMs: createdAtMs,
      ...input.size,
      ...(input.openedBy === undefined ? {} : { openedBy: input.openedBy }),
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(bridge === undefined ? {} : { on: bridge.on }),
    };
  }

  async rename(record: TerminalRecord, title: string): Promise<void> {
    const result = await this.tmux.execute(['set-option', '-t', record.tmuxSession, TITLE_OPTION, title]);
    if (result.code !== 0) throw failure('terminal no longer exists', result.stderr);
  }

  async resize(record: TerminalRecord, size: TerminalSize): Promise<void> {
    const result = await this.tmux.execute([
      'resize-window',
      '-t',
      record.tmuxSession,
      '-x',
      String(size.cols),
      '-y',
      String(size.rows),
    ]);
    if (result.code !== 0) throw failure('terminal no longer exists', result.stderr);
  }

  async write(record: TerminalRecord, bytes: Uint8Array): Promise<void> {
    for (const chunk of hexInputChunks(bytes)) {
      const result = await this.tmux.execute(['send-keys', '-H', '-t', terminalPaneTarget(record), ...chunk]);
      if (result.code !== 0) throw failure('terminal no longer exists', result.stderr);
    }
  }

  /**
   * The rows keep their trailing spaces (`-N`): tmux trims them otherwise, and a value typed with a trailing
   * space must still be found, and covered, cell for cell, before the screen is masked.
   *
   * The pane and its geometry in ONE tmux invocation: `capture-pane` then `display-message`, joined by
   * tmux's own `;`, so the rows and the cursor are read in the same server turn and cost one process
   * rather than two. A capture is taken after every keystroke and on every poll, so the spawn it saves
   * is on the path of every echo.
   */
  async capture(record: TerminalRecord, historyLines: number): Promise<TerminalCapture> {
    const target = terminalPaneTarget(record);
    const result = await this.tmux.execute([
      'capture-pane',
      '-p',
      '-e',
      '-N',
      '-S',
      `-${String(Math.max(0, Math.trunc(historyLines)))}`,
      '-t',
      target,
      ';',
      'display-message',
      '-p',
      '-t',
      target,
      '#{cursor_x}|#{cursor_y}|#{pane_width}|#{pane_height}|#{history_size}|#{pane_dead}',
    ]);
    if (result.code !== 0) throw new TerminalRuntimeError('terminal no longer exists');
    // The pane outlived its shell (tmux `remain-on-exit`): the capture still works, but the terminal is over.
    const geometry = result.stdout.replace(/\n$/u, '').split('\n').at(-1) ?? '';
    if (geometry.trim().split('|')[5] === '1') throw new TerminalRuntimeError('terminal no longer exists');
    return parseTerminalCapture(result.stdout);
  }

  /**
   * The pane's last `lines` lines as plain text — no colour codes, wrapped lines joined — which is what
   * an agent reads. Trailing blank ROWS are the unused bottom of the screen, not output, so they go. The
   * spaces ending the last line stay: a value typed with trailing spaces must still match when it is masked.
   */
  async text(record: TerminalRecord, lines: number): Promise<string> {
    const result = await this.tmux.execute([
      'capture-pane',
      '-p',
      '-J',
      '-S',
      `-${String(lines)}`,
      '-t',
      terminalPaneTarget(record),
    ]);
    if (result.code !== 0) throw new TerminalRuntimeError('terminal no longer exists');
    const rows = result.stdout.split('\n');
    while (rows.length > 0 && /^\s*$/u.test(rows.at(-1) ?? '')) rows.pop();
    return rows.join('\n');
  }

  /** The name of the program in the pane's foreground — the shell itself when nothing is running. */
  async foreground(record: TerminalRecord): Promise<string> {
    const result = await this.tmux.execute([
      'display-message',
      '-p',
      '-t',
      terminalPaneTarget(record),
      '#{pane_current_command}',
    ]);
    if (result.code !== 0) throw new TerminalRuntimeError('terminal no longer exists');
    return result.stdout.trim();
  }

  async kill(record: TerminalRecord): Promise<void> {
    const result = await this.tmux.execute(['kill-session', '-t', record.tmuxSession]);
    const knownAlive = (
      await Promise.all(
        (this.knownSessions.get(record.tmuxSession) ?? []).map(
          async pid => pid === undefined || (await processMayExist(pid)),
        ),
      )
    ).some(Boolean);
    if (
      result.code !== 0 &&
      !/can't find session/iu.test(result.stderr) &&
      !(isTmuxServerAbsent(result.stderr) && !knownAlive)
    ) {
      throw failure('could not close terminal', result.stderr);
    }
    this.knownSessions.delete(record.tmuxSession);
  }
}
