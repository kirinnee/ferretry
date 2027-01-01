import type { ChildHandle, Clock } from '@ferretry/kernel/contract';
import type { BrowserElementTarget, BrowserScreenshotFormat, BrowserTarget } from '../../contract/wire/target.ts';
import type {
  BrowserInputEvent,
  BrowserPageSnapshot,
  BrowserScreencastFrame,
  BrowserViewport,
} from '../../contract/wire/browser.ts';
import type { BrowserPageLifecycleReply, BrowserPageLifecycleRequest } from '../../contract/wire/page-lifecycle.ts';
import type { CopyElementPart } from '../pages/copy-contracts.ts';
import { COPY_VALUE_MAX_BYTES } from '../pages/copy-contracts.ts';
import {
  BROWSER_CLIPBOARD_CLEAR_WORKER_METHOD,
  BROWSER_CLIPBOARD_WORKER_METHOD,
  BROWSER_COPY_WORKER_METHODS,
  type BrowserClipboardRead,
  type BrowserCopyRead,
} from '../pages/copy-contracts.ts';
import type {
  BrowserInputClearJob,
  BrowserInputClearOutcome,
  BrowserInputDocument,
  BrowserInputFacts,
  BrowserInputFieldPointer,
  BrowserInputObservation,
  BrowserInputOutcome,
  BrowserInputShot,
  BrowserInputValue,
  BrowserPushNumberRead,
} from '../target/lib/contracts.ts';
import type { CaptchaAnswer, CaptchaWidget } from '../challenges/solver-page.ts';
import { workerInputFields } from '../target/lib/worker-port.ts';
import type { BrowserAutomation, BrowserPageActed } from '../pages/automation.ts';
import type {
  BrowserClickOptions,
  BrowserReadOptions,
  BrowserScreenshotOptions,
  BrowserTypeOptions,
  BrowserUploadMode,
} from '../pages/page-acts.ts';
import { CastPace } from '../stream/cast-pace.ts';
import { BrowserFrameGovernor } from '../stream/frame-governor.ts';
import { type IconMemory, withRememberedIcons } from './icon-memory.ts';
import type { WorkerMethod } from './elsewhere.ts';
import {
  BrowserTransportError,
  boundedReadText,
  boundedScreenshot,
  encodeWorkerRequest,
  normalizeLifecycleReply,
  normalizeWorkerActionSnapshot,
  normalizeWorkerDialog,
  normalizeWorkerSnapshot,
  normalizeWorkerStaged,
  parseWorkerLine,
  WorkerLineAssembler,
  type WorkerSnapshotResult,
  type WorkerStagedFile,
} from './protocol.ts';
import type { FrameClock } from '../stream/contracts.ts';
import { PAGE_SCRIPT_ORIGIN_MAX_CHARS, type PageScript } from '../../contract/wire/page-script.ts';
import type { PointerAct } from '../pages/pointer-acts.ts';
import { KernelFrameClock } from '../stream/frame-clock.ts';

/** The longest a document id or an origin in a copy read may be, as the input bridge bounds them. */
const COPY_READ_LIMITS = { origin: 256, navigationId: 128 } as const;

/**
 * A copy read, checked before it is believed: a value no longer than one character over the cap, the page's and
 * the frame's origin and the document, or one of the two refusals. A malformed answer is refused in words that
 * quote none of it, because it may carry a value.
 */
/** A viewport as the worker's requests carry it: the scale only when it is above 1, so a request for scale 1 is byte-for-byte what it always was. */
function sizeOf(viewport: BrowserViewport): { width: number; height: number; scale?: number } {
  const { width, height, scale } = viewport;
  return scale !== undefined && scale > 1 ? { width, height, scale } : { width, height };
}

function parseCopyRead(raw: unknown): BrowserCopyRead {
  const read = (raw ?? {}) as Record<string, unknown>;
  if (read.ok === false && (read.reason === 'missing' || read.reason === 'empty' || read.reason === 'changed'))
    return { ok: false, reason: read.reason };
  const bounded = (value: unknown, limit: number): value is string =>
    typeof value === 'string' && value !== '' && value.length <= limit;
  if (
    read.ok === true &&
    bounded(read.value, COPY_VALUE_MAX_BYTES + 1) &&
    bounded(read.origin, COPY_READ_LIMITS.origin) &&
    bounded(read.frameOrigin, COPY_READ_LIMITS.origin) &&
    bounded(read.navigationId, COPY_READ_LIMITS.navigationId)
  )
    return {
      ok: true,
      value: read.value,
      origin: read.origin,
      frameOrigin: read.frameOrigin,
      navigationId: read.navigationId,
      ...(read.editable === true ? { editable: true as const } : {}),
    };
  throw new BrowserTransportError(
    'upstream_failed',
    'the browser answered the copy in a form Ferretry does not accept',
    502,
  );
}

/** A worker answer as a snapshot, with the dialog the acted page is waiting on beside it. */
function acted(raw: unknown): BrowserPageActed {
  const snapshot = unwrap(normalizeWorkerActionSnapshot(raw));
  const dialog = normalizeWorkerDialog(raw);
  return dialog === undefined ? snapshot : { ...snapshot, dialog };
}

const READY_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 60_000;
const SHUTDOWN_TIMEOUT_MS = 2_000;

/** Only the variables a browser needs; nothing else about this host leaks into the child (today's). */
export const FORWARDED_ENVIRONMENT = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
] as const;

/** What tells a worker it drives a stealth identity's Chrome: it then connects through patchright-core (`worker/main.ts`). */
export const STEALTH_WORKER_ENVIRONMENT = { FY_BROWSER_WORKER_STEALTH: '1' } as const;

/** What gives a worker's page ids a prefix of its own, so two identities' Chromes can never mint the same id (`worker/main.ts`). */
export const PAGE_PREFIX_ENVIRONMENT = 'FY_BROWSER_PAGE_PREFIX';

/** Where this identity's Chrome keeps its profile, so the worker can read the icons Chrome already stores there (`worker/adapters/favicon-store.ts`). */
export const PROFILE_ENVIRONMENT = 'FY_BROWSER_PROFILE';

/**
 * Starts the worker PROCESS with these arguments and exactly this environment: `kernel.spawn.start` of the worker
 * program (Node over the source entry, or the compiled worker), bound by the daemon half. A test hands in its own.
 */
export type StartWorker = (args: readonly string[], env: Readonly<Record<string, string>>) => ChildHandle;

export interface WorkerClientOptions {
  /**
   * Starts the browser worker process (lead decision, port-browsers r1: a process of its own, as today). Its
   * arguments are the endpoint and, optionally, the stage directory; it reads one JSON request line per line on
   * stdin and writes JSON record lines on stdout.
   */
  readonly start: StartWorker;
  /**
   * The worker's first argument: how it reaches Chrome. Opaque to the client; the scripted test worker reads it as
   * a behaviour.
   */
  readonly endpoint: string;
  /** The daemon-owned directory the worker stages downloads and PDFs in; without one it stages nothing. */
  readonly stageDirectory?: string;
  /** The environment the allowlist is taken from ({@link FORWARDED_ENVIRONMENT}); nothing else is forwarded. */
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /** A stealth identity's worker drives Chrome without the DevTools `Runtime.enable` leak ({@link STEALTH_WORKER_ENVIRONMENT}). */
  readonly stealth?: boolean;
  /** Put before every page id this worker mints (a non-default identity's), so page ids are unique across identities. */
  readonly pagePrefix?: string;
  /** Chrome's user data directory on the machine the worker runs on, for its icon store. */
  readonly profile?: string;
  /** This identity's memory of page icons: a page of the profile gets the icon its origin was last shown with, and an icon the worker sends is added to it. */
  readonly icons?: IconMemory;
  /** What a request waiting on the worker is told when the worker is lost, instead of the generic line (a worker on another machine). */
  readonly lostSentence?: string;
  readonly readyTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly shutdownTimeoutMs?: number;
  /** Ceiling on one newline-free worker record; the default sizes a full screenshot reply. */
  readonly maxProtocolLineChars?: number;
  /** The kernel's clock: frame pacing and every timeout (a test hands in a driven one). */
  readonly clock: Clock;
  /** Floor on the interval between frames handed to viewers. */
  readonly frameIntervalMs?: number;
}

/** One JOIN of a viewer, told apart by identity: a screen can leave and come back while its first start is under way. */
interface CastJoin {
  /** Told that the picture stopped: see `BrowserAutomation.startScreencast`. */
  readonly stopped: ((document?: number) => void) | undefined;
  /** The document this screen was last told of. */
  document?: number;
  /** The time between pictures this viewer wishes the cast to keep; nothing until it says (it is counted at the ordinary pace). */
  castMs?: number | undefined;
  /** Whether it wishes crisp pictures while the page moves. */
  crisp?: boolean | undefined;
}

interface PageCast {
  /** Every viewer by its listener. */
  readonly listeners: Map<(frame: BrowserScreencastFrame) => void, CastJoin>;
  readonly governor: BrowserFrameGovernor<BrowserScreencastFrame>;
  /** The pace the governor keeps: the quickest wish of the viewers, changed at most once a second. */
  readonly pace: CastPace;
  token: string;
  /** The last start asked for: a viewer joining queues its own behind it. */
  start?: Promise<void>;
  /** A start of this cast has landed: from then until the stop the worker has the page as watched, and asks for a refused picture by itself. */
  landed: boolean;
  /** The document its pictures are of, once the worker said. */
  document?: number;
  /** The worker gave up asking, and no picture has come since. */
  stopped: boolean;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

/**
 * The browser worker process as the client drives it: request lines in, record text out, signals, and an exit it
 * can wait on. Built from the kernel's {@link ChildHandle}.
 */
interface WorkerChannel {
  readonly pid: number;
  write(line: string): void;
  onText(listener: (text: string) => void): void;
  readonly exited: Promise<number>;
  signal(signal: 'SIGTERM' | 'SIGKILL'): void;
}

function workerChannel(child: ChildHandle): WorkerChannel {
  // Nothing past stdout is read (today's worker had stderr ignored); the kernel pipes stderr, so it is drained here
  // for the child's whole life, or a chatty worker would block on a full pipe.
  void drain(child.stderr);
  return {
    pid: child.pid,
    write: line => child.write(line),
    onText: listener => {
      void (async () => {
        const decoder = new TextDecoder();
        try {
          for await (const chunk of child.stdout) listener(decoder.decode(chunk, { stream: true }));
        } catch {
          // The pipe closing with the child is the normal end of the stream; the exit says the rest.
        }
      })();
    },
    // A child killed by a signal has no code: read as -1, never as a clean 0.
    exited: child.exited.then(code => code ?? -1),
    signal: signal => {
      // GAP (kernel spawn): today signalled the worker's whole process group (`kill(-pid)`) first, so anything it
      // started died with it. `ChildHandle.kill` reaches the worker alone. The worker starts no process of its own
      // (the daemon spawns Chrome and reaps it itself, `LeasedBrowser`), so nothing is left behind by this.
      try {
        child.kill(signal);
      } catch {
        // Already gone, which is the outcome we wanted.
      }
    },
  };
}

async function drain(stream: ReadableStream<Uint8Array>): Promise<void> {
  try {
    for await (const _chunk of stream) {
      // discarded
    }
  } catch {
    // The pipe closing with the child is the normal end of this drain.
  }
}

export function workerEnvironment(source: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const key of FORWARDED_ENVIRONMENT) {
    const value = source[key];
    if (value !== undefined) environment[key] = value;
  }
  // A browser must never route loopback traffic through a proxy the host happens to configure.
  environment['NO_PROXY'] = '127.0.0.1,localhost,::1';
  environment['no_proxy'] = environment['NO_PROXY'];
  return environment;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

/** A timeout that is always cleared, so no pending request can keep the runtime alive. */
async function withTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  onTimeout: () => BrowserTransportError,
  clock: FrameClock,
): Promise<T> {
  let timer: { cancel(): void } | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = clock.schedule(() => reject(onTimeout()), timeoutMs);
      }),
    ]);
  } finally {
    timer?.cancel();
  }
}

function shutdownExpired(): BrowserTransportError {
  return new BrowserTransportError('upstream_failed', 'browser worker did not exit', 504);
}

function unwrap<TSnapshot>(result: WorkerSnapshotResult<TSnapshot>): TSnapshot {
  if (!result.ok) throw new BrowserTransportError('upstream_failed', result.message, 502);
  return result.value;
}

/**
 * Drives a browser worker child over JSON lines: one request per line out, replies, frames and
 * lifecycle records in. Every protocol decision lives in the domain; this owns the child, the pipes
 * and the clocks.
 */
export class BrowserWorkerClient implements BrowserAutomation {
  private readonly closedListeners = new Set<(pageId: string) => void>();
  private readonly changedListeners = new Set<(pageId: string) => void>();
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly ready = deferred<void>();
  private readonly exit = deferred<number>();
  /** One screencast per page, each with its own pacing, listeners and acknowledgements. */
  private readonly casts = new Map<string, PageCast>();
  private readonly clock: FrameClock;
  private readonly frameIntervalMs: number | undefined;
  private screencastSessions = 0;
  private readyState: 'pending' | 'ready' | 'failed' = 'pending';
  private closed = false;
  private closing = false;
  private readonly assembler: WorkerLineAssembler;
  private readonly requestTimeoutMs: number;
  private readonly shutdownTimeoutMs: number;
  private readonly lostSentence: string | undefined;
  private readonly icons: IconMemory | undefined;
  readonly unexpectedExit = this.exit.promise;

  private constructor(
    private readonly child: WorkerChannel,
    options: WorkerClientOptions,
  ) {
    this.assembler = new WorkerLineAssembler(options.maxProtocolLineChars);
    this.requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? SHUTDOWN_TIMEOUT_MS;
    this.clock = new KernelFrameClock(options.clock);
    this.frameIntervalMs = options.frameIntervalMs;
    this.lostSentence = options.lostSentence;
    this.icons = options.icons;
    this.readOutput();
    void this.child.exited.then(code => this.onExit(code));
  }

  /** The child process id, so an operator (or a test) can confirm the worker is really gone. */
  get pid(): number {
    return this.child.pid;
  }

  onPageClosed(listener: (pageId: string) => void): void {
    this.closedListeners.add(listener);
  }

  /** Told when a page's title, address or icon may have moved (a wake-up: the answer is a list read). */
  onPageChanged(listener: (pageId: string) => void): void {
    this.changedListeners.add(listener);
  }

  /** Spawns the worker and waits for its ready record, killing it if that never arrives. */
  static async connect(options: WorkerClientOptions): Promise<BrowserWorkerClient> {
    const child = workerChannel(
      options.start([options.endpoint, ...(options.stageDirectory === undefined ? [] : [options.stageDirectory])], {
        ...workerEnvironment(options.environment ?? {}),
        ...(options.stealth === true ? STEALTH_WORKER_ENVIRONMENT : {}),
        ...(options.pagePrefix === undefined ? {} : { [PAGE_PREFIX_ENVIRONMENT]: options.pagePrefix }),
        ...(options.profile === undefined ? {} : { [PROFILE_ENVIRONMENT]: options.profile }),
      }),
    );
    const client = new BrowserWorkerClient(child, options);
    try {
      await withTimeout(
        client.ready.promise,
        options.readyTimeoutMs ?? READY_TIMEOUT_MS,
        () => new BrowserTransportError('launch_failed', 'browser worker did not become ready', 503),
        client.clock,
      );
      return client;
    } catch (error) {
      client.closed = true;
      // A worker that failed to announce itself may already have a browser running: escalate rather
      // than firing one signal and hoping.
      await client.terminate(options.shutdownTimeoutMs ?? SHUTDOWN_TIMEOUT_MS).catch(() => undefined);
      throw error;
    }
  }

  navigate(pageId: string, url: string): Promise<BrowserPageActed> {
    return this.action('navigate', { pageId, url });
  }

  click(pageId: string, target: BrowserTarget, options: BrowserClickOptions = {}): Promise<BrowserPageActed> {
    return this.action('click', { pageId, target, ...options });
  }

  type(
    pageId: string,
    target: BrowserElementTarget,
    text: string,
    options: BrowserTypeOptions = {},
  ): Promise<BrowserPageActed> {
    return this.action('type', { pageId, target, text, ...options });
  }

  pointer(pageId: string, act: PointerAct): Promise<BrowserPageActed> {
    return this.action('pointer', { pageId, act });
  }

  async read(pageId: string, options: BrowserReadOptions = {}): Promise<BrowserPageActed & { readonly text: string }> {
    const raw = await this.request('read', { pageId, ...options });
    return { ...acted(raw), text: boundedReadText(raw) };
  }

  async screenshot(
    pageId: string,
    options: BrowserScreenshotOptions = {},
  ): Promise<
    BrowserPageActed & {
      readonly screenshotBase64: string;
      readonly screenshotFormat: BrowserScreenshotFormat;
    }
  > {
    const raw = await this.request('screenshot', { pageId, ...options });
    const format = (raw as { screenshotFormat?: unknown }).screenshotFormat;
    if (format !== 'png' && format !== 'jpeg') throw new Error('browser worker sent no screenshot format');
    return { ...acted(raw), screenshotBase64: boundedScreenshot(raw), screenshotFormat: format };
  }

  async evaluate(
    pageId: string,
    script: PageScript,
  ): Promise<BrowserPageActed & { readonly text: string; readonly scriptOrigin?: string }> {
    const raw = await this.request('evaluate', {
      pageId,
      source: script.source,
      ...(script.target === undefined ? {} : { target: script.target }),
      ...(script.timeoutMs === undefined ? {} : { timeoutMs: script.timeoutMs }),
    });
    // The origin of the world the script ran in, as the worker read it; the worker sends none when it could not read one (read as unknown).
    const origin = (raw as { scriptOrigin?: unknown }).scriptOrigin;
    return {
      ...acted(raw),
      text: boundedReadText(raw),
      ...(typeof origin === 'string' && origin.length <= PAGE_SCRIPT_ORIGIN_MAX_CHARS ? { scriptOrigin: origin } : {}),
    };
  }

  upload(
    pageId: string,
    target: BrowserElementTarget,
    paths: readonly string[],
    mode: BrowserUploadMode,
  ): Promise<BrowserPageActed> {
    return this.action('upload', { pageId, target, paths, mode });
  }

  async download(
    pageId: string,
    downloadId?: string,
  ): Promise<BrowserPageActed & { readonly staged: WorkerStagedFile }> {
    return await this.staged('download', { pageId, ...(downloadId === undefined ? {} : { downloadId }) });
  }

  async pdf(pageId: string): Promise<BrowserPageActed & { readonly staged: WorkerStagedFile }> {
    return await this.staged('pdf', { pageId });
  }

  private async staged(
    method: 'download' | 'pdf',
    params: Readonly<Record<string, unknown>>,
  ): Promise<BrowserPageActed & { readonly staged: WorkerStagedFile }> {
    const raw = await this.request(method, params);
    const staged = normalizeWorkerStaged(raw);
    if (staged === undefined) throw new BrowserTransportError('upstream_failed', 'browser worker staged no file', 502);
    return { ...unwrap(normalizeWorkerActionSnapshot(raw)), staged };
  }

  back(pageId: string): Promise<BrowserPageActed> {
    return this.action('back', { pageId });
  }

  forward(pageId: string): Promise<BrowserPageActed> {
    return this.action('forward', { pageId });
  }

  reload(pageId: string): Promise<BrowserPageActed> {
    return this.action('reload', { pageId });
  }

  async location(pageId?: string): Promise<BrowserPageSnapshot> {
    return unwrap(normalizeWorkerSnapshot(await this.request('location', pageId === undefined ? {} : { pageId })));
  }

  newPage(options: {
    readonly url?: string;
    readonly incognito?: boolean;
    readonly secureContext?: string;
    readonly boundOrigin?: string;
  }): Promise<BrowserPageActed> {
    return this.action('newPage', {
      ...(options.url === undefined ? {} : { url: options.url }),
      ...(options.incognito === true ? { incognito: true } : {}),
      ...(options.secureContext === undefined ? {} : { secureContext: options.secureContext }),
      ...(options.boundOrigin === undefined ? {} : { boundOrigin: options.boundOrigin }),
    });
  }

  closePage(pageId: string): Promise<BrowserPageActed> {
    this.casts.get(pageId)?.governor.dispose();
    this.casts.delete(pageId);
    return this.action('closePage', { pageId });
  }

  resize(pageId: string, viewport: BrowserViewport): Promise<BrowserPageActed> {
    return this.action('resize', { pageId, ...sizeOf(viewport) });
  }

  /** The page input seam's daemon side is ONE copy (`../target/lib/worker-port.ts`): every answer is parsed there. */
  private readonly inputs = workerInputFields(async (method, params) => await this.request(method, params));

  pushNumberRead(pageId: string): Promise<BrowserPushNumberRead> {
    return this.inputs.pushNumberRead(pageId);
  }

  captchaProbe(pageId: string): Promise<(CaptchaWidget & { readonly pageUrl: string }) | undefined> {
    return this.inputs.captchaProbe(pageId);
  }

  captchaInject(pageId: string, answer: CaptchaAnswer): Promise<boolean> {
    return this.inputs.captchaInject(pageId, answer);
  }

  inputDocument(pageId: string): Promise<BrowserInputDocument> {
    return this.inputs.inputDocument(pageId);
  }

  inputText(pageId: string): Promise<string> {
    return this.inputs.inputText(pageId);
  }

  /**
   * One element's text, value or attribute, for a secure copy. The value rides in this answer only; a malformed
   * answer is refused in words that quote none of it.
   */
  async copyRead(
    pageId: string,
    target: BrowserElementTarget,
    part: CopyElementPart,
    attribute?: string,
  ): Promise<BrowserCopyRead> {
    const raw = await this.request(BROWSER_COPY_WORKER_METHODS.read, {
      pageId,
      target,
      part,
      ...(attribute === undefined ? {} : { attribute }),
    });
    return parseCopyRead((raw as { read?: unknown } | null)?.read);
  }

  /** What the agent browser's clipboard holds, read by the worker in a context of its own and emptied. */
  async copyClipboard(pageId: string): Promise<BrowserClipboardRead> {
    const raw = await this.request(BROWSER_CLIPBOARD_WORKER_METHOD, { pageId });
    const answer = (raw as { read?: unknown } | null)?.read;
    const read = parseCopyRead(answer);
    return (answer as { kept?: unknown } | null)?.kept === true ? { ...read, kept: true } : read;
  }

  /** Empties the browser's clipboard: true only when the worker confirmed it. Any other answer is `false`. */
  async clearClipboard(): Promise<boolean> {
    try {
      const raw = await this.request(BROWSER_CLIPBOARD_CLEAR_WORKER_METHOD, {});
      return (raw as { cleared?: unknown } | null)?.cleared === true;
    } catch {
      return false;
    }
  }

  inputObserve(pageId: string, fields: readonly BrowserInputFieldPointer[]): Promise<BrowserInputObservation> {
    return this.inputs.inputObserve(pageId, fields);
  }

  inputRefind(
    pageId: string,
    expected: BrowserInputFacts,
    fields: readonly BrowserInputFieldPointer[],
  ): Promise<BrowserInputObservation> {
    return this.inputs.inputRefind(pageId, expected, fields);
  }

  inputShot(pageId: string, facts: BrowserInputFacts): Promise<BrowserInputShot> {
    return this.inputs.inputShot(pageId, facts);
  }

  inputType(
    pageId: string,
    expected: BrowserInputFacts,
    values: readonly BrowserInputValue[],
    submit: boolean,
  ): Promise<BrowserInputOutcome> {
    return this.inputs.inputType(pageId, expected, values, submit);
  }

  inputArm(pageId: string, expected: BrowserInputFacts, fieldIds: readonly string[]): Promise<'armed' | 'refused'> {
    return this.inputs.inputArm(pageId, expected, fieldIds);
  }

  inputClear(pageId: string, job: BrowserInputClearJob): Promise<BrowserInputClearOutcome> {
    return this.inputs.inputClear(pageId, job);
  }

  inputProbe(
    pageId: string,
    expected: BrowserInputFacts,
    fieldIds: readonly string[],
    dummy: string,
  ): Promise<'hidden' | 'shown' | 'aborted'> {
    return this.inputs.inputProbe(pageId, expected, fieldIds, dummy);
  }

  /**
   * Joins ONE page's screencast. Each viewer of the same page waits for a start of its own, queued
   * behind the one in flight: reporting success off the back of an attempt that has not landed (or
   * failed) hands the viewer a permanently black viewport and no error to explain it. Viewers of
   * different pages each get their own stream and never see each other's frames.
   */
  async startScreencast(
    pageId: string,
    viewport: BrowserViewport,
    listener: (frame: BrowserScreencastFrame) => void,
    stopped?: (document?: number) => void,
  ): Promise<void> {
    const cast = this.castOf(pageId);
    const join: CastJoin = { stopped };
    cast.listeners.set(listener, join);
    // Before the first picture this viewer is shown, which may be the next one of a cast that is running.
    this.tellDocument(join, cast.document);
    const request = async (): Promise<void> => {
      // Everybody left while this start waited its turn, and the stop is already sent: it would start a picture for nobody.
      if (cast.listeners.size === 0) return;
      await this.request('startScreencast', { pageId, ...sizeOf(viewport) });
    };
    // A viewer that joins a cast that is already running asks again, after the one in flight: Chrome sends a still page
    // no frame of its own, so the newcomer (a screen that reconnected while its old stream was still counted) would
    // otherwise wait for one for ever. The restart's first frame is inspected like any other and reaches every viewer.
    // Each join's start is its own attempt, queued behind the one ahead whether that landed or not.
    const previous = cast.start;
    if (previous === undefined) cast.governor.bind(this.newToken(cast));
    const start = previous === undefined ? request() : previous.then(request, request);
    cast.start = start;
    try {
      await start;
      cast.landed = true;
      // A cast that has just started (or started again) is held to the pace the page already has.
      if (this.frameIntervalMs === undefined) this.tellWorkerPace(pageId, cast.pace.current(), cast.pace.crisp());
    } catch (error) {
      // Left meanwhile, or left and came back: this join is over, and a newer one has a start of its own still to come.
      if (cast.listeners.get(listener) !== join) throw error;
      // A picture this page already had is asked for again by the worker for everybody who watches, this viewer included. Failing it here
      // instead would have its screen reconnect over and over, and every try would begin the worker's asks afresh.
      // Only for a refusal: a worker that does not ANSWER may be asking for nothing, and waiting on it would be silent for ever.
      const refused = error instanceof BrowserTransportError && error.status === 502;
      if (refused && cast.landed && !this.closed) {
        if (cast.stopped) this.tellStopped(join);
        return;
      }
      // This viewer's failure alone: a queued viewer tries its own start.
      cast.listeners.delete(listener);
      void this.leave(pageId, cast).catch(() => undefined);
      throw error;
    }
  }

  /** Leaves one page's screencast; the page stops streaming when its last viewer leaves. */
  async stopScreencast(pageId: string, listener: (frame: BrowserScreencastFrame) => void): Promise<void> {
    const cast = this.casts.get(pageId);
    if (cast === undefined || !cast.listeners.delete(listener)) return;
    // A viewer that leaves takes its wish along.
    cast.pace.want([...cast.listeners.values()]);
    await this.leave(pageId, cast);
  }

  /** One viewer's wish for the time between pictures: the page's cast follows the quickest of its viewers. A viewer that is not in the cast says nothing to it. */
  setScreencastPace(
    pageId: string,
    listener: (frame: BrowserScreencastFrame) => void,
    castMs: number,
    crisp: boolean,
  ): void {
    const cast = this.casts.get(pageId);
    const join = cast?.listeners.get(listener);
    if (cast === undefined || join === undefined) return;
    join.castMs = castMs;
    join.crisp = crisp;
    cast.pace.want([...cast.listeners.values()]);
  }

  /** Tells a screen which document the pictures after this are of, once for each. */
  private tellDocument(join: CastJoin, document: number | undefined): void {
    if (document === undefined || join.document === document) return;
    join.document = document;
    this.tellStopped(join, document);
  }

  private tellStopped(join: CastJoin, document?: number): void {
    try {
      join.stopped?.(document);
    } catch {
      // As with a frame: one failing viewer must not stop the reader.
    }
  }

  /** Tells the worker the time between pictures this page's cast wants, so Chrome itself is held to it. Best effort: an older worker, or a closed one, answers with nothing that matters. */
  private tellWorkerPace(pageId: string, castMs: number, crisp: boolean): void {
    void this.request('screencastPace', { pageId, castMs, crisp }).catch(() => undefined);
  }

  /** Ends the page's stream if its last viewer is gone. */
  private async leave(pageId: string, cast: PageCast): Promise<void> {
    if (cast.listeners.size > 0 || this.casts.get(pageId) !== cast) return;
    cast.governor.dispose();
    cast.pace.dispose();
    this.casts.delete(pageId);
    await this.request('stopScreencast', { pageId });
  }

  async dispatchInput(pageId: string, input: BrowserInputEvent, document?: number): Promise<void> {
    await this.request('dispatchInput', { pageId, input, ...(document === undefined ? {} : { document }) });
  }

  /**
   * Asks the worker to shut down and makes sure it is actually gone.
   *
   * The whole shutdown — the polite request AND the exit wait — is bounded by `shutdownTimeoutMs`.
   * Charging the request timeout first would let one wedged worker hold up daemon shutdown for a
   * minute per session, which is exactly what the knob exists to prevent.
   */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closing = true;
    const deadline = this.shutdownTimeoutMs;
    await withTimeout(this.request('close', {}), deadline, () => shutdownExpired(), this.clock).catch(() => undefined);
    this.closed = true;
    this.disposeCasts();
    await this.terminate(deadline);
  }

  /**
   * Escalates until the child is really gone. A browser worker routinely traps SIGTERM so it can shut
   * Chrome down cleanly, so a signal is a request, not an outcome — and reporting success while the
   * process is still alive is how orphans accumulate.
   */
  private async terminate(deadline: number): Promise<void> {
    if (await this.exitedWithin(deadline)) return;
    this.child.signal('SIGTERM');
    if (await this.exitedWithin(deadline)) return;
    this.child.signal('SIGKILL');
    if (await this.exitedWithin(deadline)) return;
    throw new BrowserTransportError('upstream_failed', 'browser worker could not be terminated', 504);
  }

  private async exitedWithin(deadline: number): Promise<boolean> {
    return withTimeout(
      this.child.exited.then(() => true),
      deadline,
      () => shutdownExpired(),
      this.clock,
    ).catch(() => false);
  }

  async lifecycle(
    pageId: string,
    request: BrowserPageLifecycleRequest,
  ): Promise<BrowserPageActed & { readonly lifecycle: BrowserPageLifecycleReply }> {
    const raw = await this.request('lifecycle', { pageId, request });
    return { ...acted(raw), lifecycle: normalizeLifecycleReply(raw) };
  }

  private async action(method: WorkerMethod, params: Readonly<Record<string, unknown>>): Promise<BrowserPageActed> {
    return acted(await this.request(method, params));
  }

  private async request(method: WorkerMethod, params: Readonly<Record<string, unknown>>): Promise<unknown> {
    if (this.closed) throw new BrowserTransportError('not_running', 'browser worker is closed', 409);
    const id = this.nextId;
    this.nextId += 1;
    const result = deferred<unknown>();
    this.pending.set(id, result);
    try {
      this.child.write(encodeWorkerRequest(id, method, params));
      const raw = await withTimeout(
        result.promise,
        this.requestTimeoutMs,
        () => new BrowserTransportError('upstream_failed', `browser ${method} timed out`, 504),
        this.clock,
      );
      if (this.icons === undefined) return raw;
      return await withRememberedIcons(raw, this.icons);
    } finally {
      this.pending.delete(id);
    }
  }

  private readOutput(): void {
    this.child.onText(text => {
      if (this.closed && this.readyState !== 'pending') return;
      const batch = this.assembler.push(text);
      for (const line of batch.lines) this.onEvent(line);
      if (batch.overflowed) this.failProtocol();
    });
  }

  private onEvent(line: string): void {
    const event = parseWorkerLine(line);
    switch (event.kind) {
      case 'ready':
        if (this.readyState !== 'pending') return;
        this.readyState = 'ready';
        this.ready.resolve();
        return;
      case 'fatal':
        if (this.readyState !== 'pending') return;
        this.readyState = 'failed';
        this.ready.reject(new BrowserTransportError('launch_failed', `browser worker failed: ${event.message}`, 503));
        return;
      case 'frame': {
        // A frame is routed to its OWN page's stream, and one for a page nobody streams is discarded:
        // a frame nobody asked for still costs every viewer a repaint.
        const cast = this.casts.get(event.frame.pageId);
        if (cast === undefined) return;
        cast.stopped = false;
        cast.governor.capture(cast.token, event.frame, () => this.acknowledgeFrame(event.ackId));
        return;
      }
      case 'picture-stopped': {
        const cast = this.casts.get(event.pageId);
        if (cast === undefined) return;
        cast.stopped = true;
        for (const join of [...cast.listeners.values()]) this.tellStopped(join);
        return;
      }
      case 'document': {
        const cast = this.casts.get(event.pageId);
        if (cast === undefined) return;
        // A picture that waits for its turn is of the document before.
        if (cast.document !== event.document) cast.governor.bind(this.newToken(cast));
        cast.document = event.document;
        for (const join of [...cast.listeners.values()]) this.tellDocument(join, event.document);
        return;
      }
      case 'page-closed':
        for (const listener of this.closedListeners) {
          try {
            listener(event.pageId);
          } catch {
            // A failing close watcher must not stop stdout: other closes and pending acts still need their answers.
          }
        }
        return;
      case 'page-changed':
        for (const listener of this.changedListeners) {
          try {
            listener(event.pageId);
          } catch {
            // A failing watcher must not stop stdout.
          }
        }
        return;
      case 'result':
        this.pending.get(event.id)?.resolve(event.result);
        this.pending.delete(event.id);
        return;
      case 'failure':
        this.pending
          .get(event.id)
          ?.reject(
            new BrowserTransportError('upstream_failed', `browser action failed: ${event.message}`, 502, event.refusal),
          );
        this.pending.delete(event.id);
        return;
      default:
        return;
    }
  }

  /** Tells the worker this frame is done with, so the browser may capture the next one. */
  private async acknowledgeFrame(ackId: number | undefined): Promise<void> {
    // A worker that acknowledges its own frames sends no ack id; pacing still applies to both.
    if (ackId === undefined) return;
    await this.request('ackFrame', { ackId });
  }

  private newToken(cast: PageCast): string {
    this.screencastSessions += 1;
    cast.token = `screencast-${String(this.screencastSessions)}`;
    return cast.token;
  }

  /**
   * One page's stream. Frames reach its viewers through its own governor, so the pace the browser
   * captures that page at follows the real end-to-end path: a frame is acknowledged only once it has
   * actually been handed to every viewer of that page.
   */
  private castOf(pageId: string): PageCast {
    const existing = this.casts.get(pageId);
    if (existing !== undefined) return existing;
    const listeners: PageCast['listeners'] = new Map();
    // Held in its own const so the pace can reach the governor it keeps: an explicit floor of the options is never overridden.
    const governor = new BrowserFrameGovernor<BrowserScreencastFrame>(
      this.clock,
      {
        write: frame => {
          for (const listener of [...listeners.keys()]) {
            try {
              listener(frame);
            } catch {
              // A failing viewer must never stop the reader: agent actions share this worker and
              // have to keep resolving.
            }
          }
          // Listeners are synchronous, so the sink is never congested; pacing is the whole job here.
          return true;
        },
      },
      {
        ...(this.frameIntervalMs === undefined ? {} : { minIntervalMs: this.frameIntervalMs }),
        // An acknowledgement the worker refused means this capture window is unusable. Rebinding
        // discards the stale window so later frames flow, instead of wedging behind
        // acknowledgements nobody will ever take.
        onAcknowledgementRejected: token => {
          if (token === cast.token && !this.closed) governor.bind(this.newToken(cast));
        },
      },
    );
    const pace = new CastPace(this.clock, (castMs, crisp) => {
      if (this.frameIntervalMs !== undefined) return;
      governor.setMinInterval(castMs);
      this.tellWorkerPace(pageId, castMs, crisp);
    });
    const cast: PageCast = {
      listeners,
      pace,
      governor,
      token: '',
      landed: false,
      stopped: false,
    };
    this.casts.set(pageId, cast);
    return cast;
  }

  private disposeCasts(): void {
    for (const cast of this.casts.values()) {
      cast.governor.dispose();
      cast.pace.dispose();
    }
    this.casts.clear();
  }

  /**
   * A record with no newline in sight has no safe resynchronization point, so the worker is stopped
   * and every caller fails rather than retaining an unbounded string.
   */
  private failProtocol(): void {
    if (this.closed) return;
    const launching = this.readyState === 'pending';
    const error = new BrowserTransportError(
      launching ? 'launch_failed' : 'upstream_failed',
      'browser worker emitted an oversized protocol record',
      launching ? 503 : 502,
    );
    this.assembler.reset();
    this.closed = true;
    this.disposeCasts();
    if (launching) {
      this.readyState = 'failed';
      this.ready.reject(error);
    } else {
      // Stopped by a protocol violation rather than a normal close, so anything waiting on the exit
      // signal must not hang.
      this.exit.resolve(-1);
    }
    this.rejectPending(error);
    this.child.signal('SIGTERM');
  }

  private onExit(code: number): void {
    const unexpected = !this.closed && !this.closing;
    this.closed = true;
    if (this.readyState === 'pending') {
      this.readyState = 'failed';
      this.ready.reject(
        new BrowserTransportError('launch_failed', this.lostSentence ?? 'browser worker exited during launch', 503),
      );
    }
    if (unexpected) this.exit.resolve(code);
    this.rejectPending(new BrowserTransportError('upstream_failed', this.lostSentence ?? 'browser worker exited', 502));
  }

  private rejectPending(error: BrowserTransportError): void {
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const item of waiting) item.reject(error);
  }
}
