import { z } from 'zod';
import { workerEnvironment, PAGE_PREFIX_ENVIRONMENT, PROFILE_ENVIRONMENT } from './client.ts';
import { BrowserControlError, browserEnvironment, honestChromeUserAgent } from './control/index.ts';
import { CDP_PIPE_ENDPOINT } from './cdp-pipe.ts';
import { ELSEWHERE_ENVIRONMENT, UNDER_A_YES } from './elsewhere.ts';
import { chromiumEngine } from './engine.ts';
import { type HostChild, type HostPorts, reaped, type RunningHost } from './host.ts';

/**
 * A PAGE UNDER THE OWNER'S YES: what this program does when the worker starts it with `--host under-a-yes`. It differs from a profile of the
 * owner's (host.ts) in everything that matters to somebody who does not trust the daemon or the page:
 *
 * - The WORKER writes the launch. It holds a size and the beginning of the page names, and no profile, proxy, path, program or mode.
 * - The folder is made for the one yes, and the worker takes it away afterwards. HOME and TMPDIR stand in it too.
 * - Chrome's own sandbox is ON. Where the computer cannot give it one, no browser opens, and the sentence says what would help.
 * - It is driven over a pipe, so no port stands open there for other users. A site can see that the browser is driven.
 * - It counts as open only when a page in it has answered. A Chrome that starts and dies was never open.
 */
const UnderYesLaunchSchema = z.strictObject({
  view: z.strictObject({ width: z.number().int().min(100).max(8_192), height: z.number().int().min(100).max(8_192) }),
  prefix: z.string().regex(/^[a-z0-9-]{1,80}$/u),
});

/** From here on Chrome asks before a page from outside may call a local address. */
const CHROME_AT_LEAST = 142;
const ANSWER_WITHIN_MS = 30_000;
const TAIL = 2_048;
/** The variable the worker marks everything with that it starts under a yes, so an end finds it. */
const MARK = 'FYW_COMMAND';

/** Why no browser opens there: one word for the worker, which says it on before anybody gives a yes, and the sentence for whoever tried. */
const WHY = {
  root: 'Chrome does not run as root. Run fyw as an ordinary user there.',
  old: 'The Chrome there is too old for this. Update Google Chrome there.',
  package: 'Chrome cannot protect itself there. Install Google Chrome from its package there.',
  system: 'Pages do not open there, commands do: that system does not let Chrome protect itself.',
  none: 'There is no Chrome there that could be started. Install Google Chrome from its package there.',
} as const;
type Why = keyof typeof WHY;
const DIED = 'Chrome did not open a page there';

interface Reply {
  readonly id?: unknown;
  readonly type?: unknown;
  readonly ok?: unknown;
  readonly error?: unknown;
  readonly result?: { readonly actedPageId?: unknown; readonly text?: unknown };
}

/** The worker's lines, one by one, until `own` is done with them; the rest goes on as it was written. */
class Lines {
  #rest = '';
  readonly #waiting: ((line: Reply) => boolean)[] = [];
  #open = false;

  constructor(private readonly pass: (text: string) => void) {}

  hear(text: string): void {
    if (this.#open) {
      this.pass(text);
      return;
    }
    this.#rest += text;
    for (let end = this.#rest.indexOf('\n'); end >= 0 && !this.#open; end = this.#rest.indexOf('\n')) {
      const line = this.#rest.slice(0, end);
      this.#rest = this.#rest.slice(end + 1);
      let said: Reply;
      try {
        said = JSON.parse(line) as Reply;
      } catch {
        continue;
      }
      const at = this.#waiting.findIndex(wants => wants(said));
      if (at >= 0) this.#waiting.splice(at, 1);
    }
  }

  async next(wants: (line: Reply) => boolean): Promise<Reply> {
    return await new Promise(done =>
      this.#waiting.push(line => {
        if (!wants(line)) return false;
        done(line);
        return true;
      }),
    );
  }

  /** From here on everything belongs to the daemon. */
  open(): void {
    this.#open = true;
    if (this.#rest !== '') this.pass(this.#rest);
    this.#rest = '';
  }
}

const majorOf = (version: string): number => Number(/(\d+)\.\d+\.\d+\.\d+/u.exec(version)?.[1] ?? Number.NaN);

/** Which of the two ways out helps where Chrome found no sandbox: a packaged Chrome brings a helper of its own with it. */
const noSandbox = (ports: HostPorts, executable: string): Why =>
  /^\/(?:usr|opt|snap)\//u.test(executable) || ports.exists('/.dockerenv') || ports.exists('/run/.containerenv')
    ? 'system'
    : 'package';

/** Starts the browser for one yes, or says why not. `undefined` means a fatal record was sent. */
export async function startUnderYes(
  ports: HostPorts,
  launchText: string,
  abort: AbortSignal = new AbortController().signal,
): Promise<RunningHost | undefined> {
  const fatal = (error: string, why?: Why): undefined => {
    ports.say({ type: 'fatal', error, ...(why === undefined ? {} : { why }) });
    return undefined;
  };
  const no = (why: Why): undefined => fatal(WHY[why], why);
  let launch: z.infer<typeof UnderYesLaunchSchema>;
  try {
    launch = UnderYesLaunchSchema.parse(JSON.parse(launchText));
  } catch {
    return fatal('This browser program and its worker do not fit together. Update Ferretry there.');
  }
  if (ports.root) return no('root');

  let executable: string;
  let version: string;
  try {
    executable = chromiumEngine.executable(
      { platform: ports.platform, exists: ports.exists, which: ports.which },
      ports.environment,
    );
    version = await ports.version(executable);
  } catch {
    return no('none');
  }
  if (!(majorOf(version) >= CHROME_AT_LEAST)) return no('old');

  const leased = await ports.lease(`${ports.stateDirectory}/page`);
  if (typeof leased === 'string') return fatal(leased);
  let chrome: HostChild | undefined;
  let worker: HostChild | undefined;
  const release = async (): Promise<void> => {
    if (worker !== undefined && !(await reaped(worker, ports, 'SIGTERM'))) await worker.exited;
    if (chrome !== undefined && !(await reaped(chrome, ports, 'SIGINT'))) await chrome.exited;
    await leased.release();
  };
  let tail = '';
  let unprotected = false;
  try {
    const userAgent = honestChromeUserAgent(version, ports.platform, ports.arch);
    const [program = '', ...args] = chromiumEngine.command(
      executable,
      leased.path,
      { kind: 'pipe' },
      launch.view,
      ports.platform,
      'headless',
      { sandbox: true, ...(userAgent === undefined ? {} : { userAgent }) },
    );
    const mark = ports.environment[MARK];
    const marked: Readonly<Record<string, string>> = mark === undefined ? {} : { [MARK]: mark };
    // No display, no clipboard and no service of whoever sits at that computer.
    const { DBUS_SESSION_BUS_ADDRESS: _bus, XDG_RUNTIME_DIR: _runtime, ...rest } = ports.environment;
    const environment = Object.entries({ ...browserEnvironment(undefined, rest), ...marked });
    chrome = ports.startChrome(
      program,
      args,
      Object.fromEntries(environment.filter((entry): entry is [string, string] => entry[1] !== undefined)),
      true,
    );
    const heard = chrome.output;
    void (async () => {
      for await (const text of heard) tail = (tail + text).slice(-TAIL);
    })().catch(() => undefined);
    const stage = await ports.stage('page');
    const driver = ports.startWorker(
      [CDP_PIPE_ENDPOINT, stage],
      {
        ...workerEnvironment(ports.environment),
        ...marked,
        [PAGE_PREFIX_ENVIRONMENT]: launch.prefix,
        [PROFILE_ENVIRONMENT]: leased.path,
        [ELSEWHERE_ENVIRONMENT]: UNDER_A_YES,
      },
      chrome,
    );
    worker = driver;
    const lines = new Lines(ports.pass);
    void (async () => {
      for await (const text of driver.output) lines.hear(text);
    })().catch(() => undefined);

    const gone = Promise.race([driver.exited, chrome.exited]);
    let over = false;
    void gone.then(() => {
      over = true;
    });
    const stopped = new Promise<void>(done => {
      if (abort.aborted) done();
      else abort.addEventListener('abort', () => done(), { once: true });
    });
    const answered = await Promise.race([
      answers(driver, lines),
      gone.then(() => false),
      stopped.then(() => false),
      ports.sleep(ANSWER_WITHIN_MS).then(() => false),
    ]);
    if (abort.aborted) throw new BrowserControlError('launch_failed', 'The browser was stopped while it was starting.');
    if (!answered || over) {
      unprotected = /sandbox/iu.test(tail);
      const last = tail.replace(/\s+/gu, ' ').trim();
      throw new BrowserControlError('launch_failed', `${DIED}${last === '' ? '.' : `: ${last.slice(-300)}`}`);
    }
    ports.say({ type: 'ready' });
    lines.open();
    const ended = gone.then(async code => {
      await release();
      return code ?? 1;
    });
    return { toWorker: text => driver.write(text), ended, stop: () => driver.kill('SIGTERM') };
  } catch (error) {
    await release();
    if (unprotected) return no(noSandbox(ports, executable));
    return fatal(error instanceof BrowserControlError ? error.message : 'The browser did not start on this computer.');
  }
}

/** Opens an empty page, has it work something out, and closes it. Numbers below zero are this program's own: the daemon counts from one. */
async function answers(worker: HostChild, lines: Lines): Promise<boolean> {
  const ready = await lines.next(line => line.type === 'ready' || line.type === 'fatal');
  if (ready.type !== 'ready') return false;
  const ask = async (id: number, method: string, params: object): Promise<Reply> => {
    const answer = lines.next(line => line.id === id);
    worker.write(`${JSON.stringify({ id, method, params })}\n`);
    return await answer;
  };
  const pageId = (await ask(-1, 'newPage', {})).result?.actedPageId;
  if (typeof pageId !== 'string') return false;
  const sum = (await ask(-2, 'evaluate', { pageId, source: '() => 6 * 7' })).result?.text;
  await ask(-3, 'closePage', { pageId });
  return typeof sum === 'string' && sum.includes('42');
}
