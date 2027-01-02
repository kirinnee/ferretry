import {
  MAX_PAGE_BROWSERS,
  PAGE_OPENS_WITHIN_MS,
  type PageHostFrame,
  PageHostFrameSchema,
  type PageWorkerFrame,
} from '../../../contract/page-wire.ts';
import { type ByteLink, FrameLink, NO_PAGE } from '../../../contract/index.ts';
import type { CommandServer, CommandProcesses } from '../../commands/serve.ts';
import { Outgoing } from './outgoing.ts';
import { HOST_FLAG } from './program.ts';

/**
 * A BROWSER UNDER THE OWNER'S YES, on the worker. The grant is the commands' own (`commands/serve.ts`): nothing opens without one that covers
 * `page`, and every end of it ends the browser too.
 *
 * ONE browser for a yes, in a folder made for it and for nothing else: profile, HOME, temporary files. The order of an end is what this
 * file is about: the processes first, looked at until none is left, then the folder, then it is told. The launch is written HERE, from a size
 * and a prefix; the daemon's words never name a profile, a proxy, a path or a program.
 */

/** What the browser program is told, and says back before it reads anything: a program from before this list does not know it. */
const UNDER_A_YES = 'under-a-yes';
const OLDER =
  'The browser program on that computer is older than its worker. Update Ferretry there, then start fyw there again.';
const SLOW = 'The browser there did not open in time. Try again.';
const NO_FOLDER = 'No folder could be made here for a browser';
const TOO_MUCH = 'The browser there said more than this link could carry, so it was closed. Open the page again.';
const SENTENCE_MAX = 400;
/** How long it may take to its first line, which it says before it does anything. */
const FIRST_LINE_WITHIN_MS = 20_000;
const LINE_MAX = 64 * 1024;

export interface PageChild {
  readonly output: AsyncIterable<string>;
  write(text: string): void;
  readonly exited: Promise<number | null>;
  /** Its own process group. */
  readonly group: number;
}

export interface PagePorts {
  /** The browser program, told to run as a worker's host, or why there is none. */
  readonly command: () => readonly string[] | string;
  /** Starts it with this folder as its whole world. `onGroup`: a further process group it started (Chrome's). */
  readonly start: (
    command: readonly string[],
    place: { readonly folder: string; readonly mark: string },
    onGroup: (group: number) => void,
  ) => Promise<PageChild | undefined>;
  /** A new empty folder that only this user can open. */
  readonly folder: () => Promise<string>;
  /** Takes a folder away with all in it, following no link out of it. `false`: something of it is still there. */
  readonly remove: (folder: string) => Promise<boolean>;
  /** Whether a process whose command line names this folder still stands. */
  readonly named: (folder: string) => boolean;
  readonly processes: Pick<CommandProcesses, 'end' | 'hold'>;
  readonly after: (delayMs: number, run: () => void) => () => void;
  /** Milliseconds that only go on. */
  readonly now: () => number;
  readonly say: (line: string) => void;
}

/** What the program said until a page had answered: it stands, or why not. */
type Opening =
  | { readonly ok: true; readonly rest: string; readonly more: AsyncIterator<string> }
  | { readonly ok: false; readonly sentence: string; readonly why?: string };

interface Said {
  readonly type?: unknown;
  readonly list?: unknown;
  readonly error?: unknown;
  readonly why?: unknown;
}

/**
 * Reads the program's first two lines. The launch goes to it only after the first, which says that it holds the list for a yes: one from before it
 * says something else or waits in silence.
 */
async function opening(child: PageChild, launch: string, silent: Promise<undefined>): Promise<Opening> {
  const more = child.output[Symbol.asyncIterator]();
  let text = '';
  const line = async (): Promise<Said | undefined> => {
    for (;;) {
      const end = text.indexOf('\n');
      if (end >= 0) {
        const one = text.slice(0, end);
        text = text.slice(end + 1);
        try {
          const said: unknown = JSON.parse(one);
          return typeof said === 'object' && said !== null ? said : {};
        } catch {
          return {};
        }
      }
      const next = text.length > LINE_MAX ? undefined : await more.next();
      if (next === undefined || next.done === true) return undefined;
      text += next.value;
    }
  };
  const first = await Promise.race([line(), silent]);
  if (first?.type !== 'list' || first.list !== UNDER_A_YES) return { ok: false, sentence: OLDER, why: 'update' };
  child.write(`${launch}\n`);
  const second = await line();
  if (second?.type === 'ready') return { ok: true, rest: `{"type":"ready"}\n${text}`, more };
  return {
    ok: false,
    sentence:
      typeof second?.error === 'string'
        ? second.error.slice(0, SENTENCE_MAX)
        : 'The browser there ended while it opened.',
    ...(typeof second?.why === 'string' && /^[a-z]{1,10}$/u.test(second.why) ? { why: second.why } : {}),
  };
}

interface OpenPage {
  readonly write: (text: string) => void;
  readonly took: (chars: number) => void;
  readonly end: () => void;
}

const launchOf = (view: { readonly width: number; readonly height: number }, prefix: string): string =>
  JSON.stringify({ view, prefix });

/** One per program, as the grants are. */
export class PageServer {
  /** By ferret: the browser of its yes, until its folder is gone. */
  readonly #standing = new Set<string>();

  constructor(
    private readonly ports: PagePorts,
    private readonly grants: Pick<CommandServer, 'refusal' | 'begin'>,
  ) {}

  /** Serves one link's lane. Returns what to call when the link ends. */
  serve(lane: ByteLink): () => void {
    const frames = new FrameLink<PageHostFrame, PageWorkerFrame>(lane, PageHostFrameSchema);
    const open = new Map<number, OpenPage>();
    const stop = (): void => {
      for (const one of open.values()) one.end();
    };
    frames.onFrame(frame => {
      if (frame.t === 'data') open.get(frame.ch)?.write(frame.text);
      else if (frame.t === 'took') open.get(frame.ch)?.took(frame.chars);
      else if (frame.t === 'close') open.get(frame.ch)?.end();
      else
        void this.#open(frame, frames, open).catch(() => {
          this.ports.say('Something went wrong with a browser here, so the link is ended.');
          frames.close();
        });
    });
    frames.onEnd(why => {
      if (open.size > 0) this.ports.say(`Web pages over this link ended (${why}), ${open.size} browser(s) with them.`);
      stop();
    });
    return () => frames.close();
  }

  async #open(
    frame: Extract<PageHostFrame, { t: 'open' }>,
    frames: FrameLink<PageHostFrame, PageWorkerFrame>,
    open: Map<number, OpenPage>,
  ): Promise<void> {
    const { ch, id, ferret, view, prefix } = frame;
    const { ports } = this;
    const refuse = (sentence: string): void => void frames.send({ t: 'refused', ch, sentence });
    const no = this.grants.refusal(ferret, 'page');
    if (no !== undefined) return refuse(no);
    if (open.has(ch) || this.#standing.has(ferret))
      return refuse('The browser for this yes runs there already, or is still closing. Try again in a few seconds.');
    if (this.#standing.size >= MAX_PAGE_BROWSERS)
      return refuse(`${MAX_PAGE_BROWSERS} browsers run there already. Wait until one has closed.`);
    const command = ports.command();
    if (typeof command === 'string') return refuse(command.slice(0, SENTENCE_MAX));

    const groups = new Set<number>();
    let ended = (): void => undefined;
    const toldToEnd = new Promise<void>(done => {
      ended = done;
    });
    let asked = false;
    let mark = '';
    let ending: Promise<boolean> | undefined;
    const end = (): void => {
      asked = true;
      ended();
      if (groups.size > 0) ending ??= ports.processes.end(mark, groups);
    };
    const under = this.grants.begin(ferret, 'page', id, end);
    if (under === undefined) return refuse('This was sent before. It is never opened twice.');
    mark = under.mark;
    this.#standing.add(ferret);
    const hold = (group: number): void => {
      groups.add(group);
      under.hold(group);
      // An end that came before this group was known has not ended it.
      if (asked || !under.stands()) {
        ending = undefined;
        end();
      }
    };
    let folder: string | undefined;
    let child: PageChild | undefined;
    let sentence: string | undefined;
    const outgoing = new Outgoing(
      text => void frames.send({ t: 'data', ch, text }),
      ports.now,
      () => {
        sentence = TOO_MUCH;
        ports.say(TOO_MUCH);
        end();
      },
    );
    open.set(ch, { write: text => child?.write(text), took: chars => outgoing.took(chars), end });
    let told: PageWorkerFrame = { t: 'refused', ch, sentence: 'The browser there did not start.' };
    try {
      folder = await ports.folder().catch(error => void ports.say(`${NO_FOLDER}: ${String(error)}`));
      if (folder !== undefined && !asked && under.stands()) child = await ports.start(command, { folder, mark }, hold);
      if (child !== undefined) {
        hold(child.group);
        const stopped = toldToEnd.then(
          (): Opening => ({ ok: false, sentence: 'The yes for it ended while it opened.' }),
        );
        const first = await Promise.race([this.#opened(child, launchOf(view, prefix)), stopped]);
        if (first.ok) {
          frames.send({ t: 'opened', ch });
          outgoing.say(first.rest);
          const pumped = (async () => {
            for (let next = await first.more.next(); next.done !== true; next = await first.more.next())
              outgoing.say(next.value);
          })()
            .catch(() => undefined)
            .then(async () => await outgoing.ended());
          const code = await Promise.race([child.exited, toldToEnd.then(() => null)]);
          // Its last words go before its end is told. An end that was asked for waits for no line.
          if (!asked) await Promise.race([pumped, toldToEnd]);
          told = { t: 'ended', ch, code };
        } else told = { t: 'refused', ch, sentence: first.sentence };
      }
    } finally {
      const left = await this.#clear(mark, groups, ending, folder);
      under.done();
      this.#standing.delete(ferret);
      open.delete(ch);
      if (left !== undefined) ports.say(left);
      // Once its end is told the channel is nobody's: what a process that still holds the pipe writes then is read and let go.
      outgoing.stop();
      const why = [sentence, left].filter(each => each !== undefined).join(' ');
      frames.send(told.t === 'ended' && why !== '' ? { ...told, sentence: why } : told);
    }
  }

  /** {@link opening}, within its two limits. */
  async #opened(child: PageChild, launch: string): Promise<Opening> {
    const stops: (() => void)[] = [];
    const within = <T>(ms: number, late: T): Promise<T> =>
      new Promise(done => void stops.push(this.ports.after(ms, () => done(late))));
    try {
      return await Promise.race([
        opening(child, launch, within(FIRST_LINE_WITHIN_MS, undefined)),
        within<Opening>(PAGE_OPENS_WITHIN_MS, { ok: false, sentence: SLOW }),
      ]);
    } finally {
      for (const stop of stops) stop();
    }
  }

  /** Processes, then the folder. Answers what is left, in a sentence for the person; nothing when nothing was found. */
  async #clear(
    mark: string,
    groups: ReadonlySet<number>,
    ending: Promise<boolean> | undefined,
    folder: string | undefined,
  ): Promise<string | undefined> {
    const all = groups.size === 0 || (await (ending ?? this.ports.processes.end(mark, groups)));
    if (folder === undefined) return undefined;
    // Found by the folder's name alone it is only said, never ended: a name in a command line proves nobody's process.
    const running = !all || this.ports.named(folder);
    const gone = await this.ports.remove(folder);
    if (running) return 'Something of the browser there is still running.';
    return gone
      ? undefined
      : 'The browser there is closed, but its folder could not be taken away, so its sign-ins may still be on that disk. fyw tries again when it starts.';
  }

  /**
   * Opens a browser once for nobody, before anybody is asked for a yes: whether pages open here at all. `undefined`: they do. Otherwise the
   * word the hello says it with ({@link NO_PAGE}). A try that breaks on something of this computer's is a no as well, with its reason in the log:
   * without a word nobody could tell it from a worker that is too old.
   */
  async tried(mark: string): Promise<string | undefined> {
    return await this.#try(mark).catch((error: unknown) => {
      this.ports.say(`The one try of a browser here broke: ${String(error)}`);
      return NO_PAGE;
    });
  }

  async #try(mark: string): Promise<string | undefined> {
    const { ports } = this;
    const command = ports.command();
    if (typeof command === 'string') return `${NO_PAGE}program`;
    const groups = new Set<number>();
    const hold = (group: number): void => {
      groups.add(group);
      ports.processes.hold(group);
    };
    const folder = await ports.folder();
    try {
      const child = await ports.start(command, { folder, mark }, hold);
      if (child === undefined) return `${NO_PAGE}program`;
      hold(child.group);
      const first = await this.#opened(child, launchOf({ width: 800, height: 600 }, 'try-'));
      return first.ok ? undefined : `${NO_PAGE}${first.why ?? ''}`;
    } finally {
      await this.#clear(mark, groups, undefined, folder);
    }
  }
}

/** The browser program as a worker starts it for a page under a yes. */
export const pageCommand = (found: readonly string[] | string): readonly string[] | string =>
  typeof found === 'string' ? found : [...found.filter(word => word !== HOST_FLAG), HOST_FLAG, UNDER_A_YES];
