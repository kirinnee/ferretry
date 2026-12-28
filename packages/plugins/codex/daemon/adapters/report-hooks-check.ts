import type { Clock, FencedPath, RootHandle, SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { codexSignalCheckArguments, codexSignalHooksTrusted, SYSTEM_CURLS } from '../lib/signal-hook.ts';
import type { ReportHooksCheck } from '../lib/update/index.ts';
import { probeEnvironment } from './probe.ts';

/** How long the whole exchange gets. Measured: about a second. */
const DEADLINE = milliseconds(10_000);

/** The most an answer may be. The six owned hooks and one stranger fit well below it. */
const MOST_CHARACTERS = 1_000_000;

export interface ReportHooksCheckPorts {
  readonly spawn: Pick<SpawnPort, 'start'>;
  readonly clock: Pick<Clock, 'after'>;
  /** A folder of this plugin's own: Codex refuses to start when its `CODEX_HOME` is not there. */
  readonly workspace: Pick<RootHandle, 'resolve' | 'makeDirectory'>;
  /** Whether this host can run the program at this path; a look that could not be made answers no as well. */
  readonly runnable: (path: string) => Promise<boolean>;
  readonly environment: (name: 'PATH' | 'LANG') => Promise<string | undefined>;
  readonly clientVersion: string;
  readonly warn: (message: string) => void;
  readonly signal?: AbortSignal;
}

/**
 * Asks a Codex executable itself, before any launch carries our report hooks, whether it trusts exactly those six. The form of a
 * trust entry is Codex's own and undocumented, so a release may change it; a launch that carried hooks such a release does not trust
 * would stop at "Hooks need review" before it took the ferret's task. `hooks/list` runs no hook, and the child sees only
 * {@link probeEnvironment}: a home of this check's own that no login is ever put in, and every proxy pointed at nothing.
 */
export class HostReportHooksCheck implements ReportHooksCheck {
  #saidOff = false;
  #saidUntrusted = new Set<string>();

  constructor(private readonly ports: ReportHooksCheckPorts) {}

  async trusted(binary: string, version: string): Promise<boolean | undefined> {
    const overlay = codexSignalCheckArguments(version);
    // A release our hooks are not made for carries none of them: nothing to ask, and the version alone keeps them out.
    if (overlay.length === 0) return true;
    try {
      const result = await this.#hooksList(binary, overlay);
      if (result === undefined) return undefined;
      const trusted = codexSignalHooksTrusted(result);
      const executable = `${binary}:${version}`;
      if (!trusted && !this.#saidUntrusted.has(executable)) {
        this.#saidUntrusted.add(executable);
        this.ports.warn(
          `Codex ${version} does not read the approval of Ferretry's own hooks as expected; its ferrets start without them`,
        );
      } else if (trusted) await this.#sayWithoutCurl();
      return trusted;
    } catch {
      return undefined;
    }
  }

  /** Approved hooks that can send nothing are silent, so the daemon says it, once. */
  async #sayWithoutCurl(): Promise<void> {
    if (this.#saidOff) return;
    for (const curl of SYSTEM_CURLS) if (await this.ports.runnable(curl)) return;
    // `/bin/sh` is on every host: when even that is "not there", the looks failed (a very busy computer) and prove nothing.
    if (!(await this.ports.runnable('/bin/sh'))) return;
    this.#saidOff = true;
    this.ports.warn(
      `Codex's reports to Ferretry (turn ended, waiting for you, compaction) are off on this machine: there is no ${SYSTEM_CURLS.join(', ')}. Codex ferrets work as before; install curl there to turn the reports on.`,
    );
  }

  async #folder(name: string): Promise<FencedPath> {
    const folder = this.ports.workspace.resolve(name);
    if (!folder.ok) throw new Error(`the hooks check's folder could not be placed: ${folder.error}`);
    await this.ports.workspace.makeDirectory(folder.value);
    return folder.value;
  }

  async #hooksList(binary: string, overlay: readonly string[]): Promise<unknown> {
    const { environment, spawn, clock, clientVersion, signal } = this.ports;
    const home = await this.#folder('home');
    await this.#folder('home/.codex');
    const work = await this.#folder('work');
    const [path, lang] = await Promise.all([environment('PATH'), environment('LANG')]);
    signal?.throwIfAborted();
    const child = spawn.start(binary, ['app-server', '--stdio', ...overlay], {
      cwd: work,
      env: probeEnvironment(binary, home, { PATH: path, LANG: lang }),
      inheritEnv: false,
      ownGroup: true,
    });
    const reader = child.stdout.getReader();
    // Read and dropped: a full pipe would hold the child, and nothing it says there may reach a log.
    void child.stderr.pipeTo(new WritableStream()).catch(() => undefined);
    let stop = () => {};
    const stopped = new Promise<undefined>(resolve => {
      const cancelTimer = clock.after(DEADLINE, () => resolve(undefined));
      const abort = () => resolve(undefined);
      signal?.addEventListener('abort', abort, { once: true });
      stop = () => {
        cancelTimer();
        signal?.removeEventListener('abort', abort);
      };
    });
    try {
      const clientInfo = { name: 'ferretry', title: 'ferretry', version: clientVersion };
      for (const message of [
        { id: 1, method: 'initialize', params: { clientInfo } },
        { method: 'initialized' },
        { id: 2, method: 'hooks/list', params: { cwds: [work] } },
      ])
        child.write(`${JSON.stringify(message)}\n`);
      return await Promise.race([answerTo(2, reader), stopped]);
    } finally {
      stop();
      child.kill('SIGKILL');
      // Not waited for: a descendant that holds the pipe open must not hold this check.
      void reader.cancel().catch(() => undefined);
    }
  }
}

/** The result of one request, from line-delimited JSON; `undefined` when the stream ends, overflows or refuses it. */
async function answerTo(id: number, reader: ReadableStreamDefaultReader<Uint8Array>): Promise<unknown> {
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const next = await reader.read();
    if (next.done) return undefined;
    buffer += decoder.decode(next.value, { stream: true });
    if (buffer.length > MOST_CHARACTERS) return undefined;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim() === '') continue;
      const message = JSON.parse(line) as { readonly id?: unknown; readonly result?: unknown } | null;
      if (message?.id === id) return message.result;
    }
  }
}
