import { type ByteLink, FrameLink, type YesAllows, type YesKey } from '../../contract/index.ts';
import {
  COMMAND_CHUNK_BYTES,
  COMMAND_OUTPUT_MAX_BYTES,
  type CommandHostFrame,
  CommandHostFrameSchema,
  type CommandWorkerFrame,
  commandWordsRefusal,
  MAX_COMMANDS,
  MAX_TERMINALS,
} from '../../contract/command-wire.ts';
import type { CommandChild, CommandExit, CommandSpec, CommandStart } from './child.ts';
import type { OwnersYes } from './owner.ts';
import type { TerminalChild, TerminalSpec, TerminalStart } from './terminal.ts';

/**
 * THE WORKER'S END OF THE COMMANDS LANE. Only a worker started with `--offer terminal` runs this at all.
 *
 * THE GRANT IS HERE. It is made by the owner's own signature (`owner.ts`) and by nothing else, for one ferret, and its time is counted here
 * by two clocks. The daemon may end it (that only takes away) and can neither make one nor make one longer. Which ferret a command
 * comes from is the daemon's word.
 *
 * THE LINK'S END IS THE END of everything that runs: the grant stays for the next link, its processes do not. What a command left
 * running when it ended (`server &`) lives on under its grant, so the next command can use it, and ends with the grant or the link.
 * One id runs once for as long as this program lives.
 */

/** Past this much unsent output the worker stops reading its commands, which then wait as they would for a slow pipe. */
const WAITING_MAX_BYTES = 1_048_576;
/**
 * While a live terminal is open on the link everybody sends in turns, so much at a time. Small, for the session below has up to 32 records on
 * their way, whatever their size, and all of them come before what is printed now.
 */
const TURN_BYTES = 2 * 1024;
/** Then a turn is taken only while less than this waits in ALL layers below. */
const TURN_WAITING_MAX_BYTES = 16 * 1024;
/** Somebody else on the link (a browser, a phone) may keep those layers full: a turn is taken after this long all the same. */
const TURN_AFTER_MS = 250;
const WAIT_MS = 20;
/** How long the last output of a command may still come once it has ended. Time in which WE hold it back for the link is not counted. */
const LAST_OUTPUT_MS = 1_000;
/** How often the clocks are read. */
const CLOCK_EVERY_MS = 1_000;
const IDS_KEPT = 4_096;
const SENTENCE_MAX = 400;

/** What touches processes (`child.ts`); a port, so the rules above are a table of tests. */
const isTerminal = (child: CommandChild | TerminalChild): child is TerminalChild => 'hangUp' in child;

export interface CommandProcesses {
  start(spec: CommandSpec): Promise<CommandStart>;
  /** A login shell on a real terminal (`terminal.ts`). */
  open(spec: TerminalSpec): Promise<TerminalStart>;
  /** Ends what carries a mark beginning with `prefix`, and the groups. `false`: what still runs is another user's. */
  end(prefix: string, groups: Iterable<number>): Promise<boolean>;
  left(mark: string, group: number): 'ours' | 'theirs' | undefined;
  forgetEmpty(groups: Set<number>): void;
  /** Whether what begins now would also end if this worker were killed hard. Nothing begins while it would not. */
  ready(): boolean;
  /** From here on this group ends with the worker too, however the worker ends. */
  hold(group: number): void;
}

export interface CommandServerPorts {
  readonly processes: CommandProcesses;
  readonly owner: Pick<OwnersYes, 'number' | 'run' | 'change' | 'stillKnown'>;
  /** What begins every mark of THIS worker, so it never touches another one's. */
  readonly own: string;
  /** A clock that only runs forward. */
  readonly forward: () => number;
  /** The clock on the wall. It also counts the time this computer slept. */
  readonly wall: () => number;
  readonly after: (delayMs: number, run: () => void) => () => void;
  readonly say: (line: string) => void;
}

/** One thing that runs under a grant: a command, or what else a yes can allow. */
export interface Under {
  /** Stands in the environment of every process of it, so an end finds them. */
  readonly mark: string;
  /**
   * A process group of it has started: it ends with the grant, and with this worker however that one ends. ASK {@link stands} RIGHT AFTER IT: an end
   * that came between the beginning and this has looked at the groups already, so then the caller ends this one itself.
   */
  readonly hold: (group: number) => void;
  /** Whether it may go on: no end has reached it, and the yes still covers it. Look again after anything that was waited for. */
  readonly stands: () => boolean;
  /** It is over. */
  readonly done: () => void;
}

/** What runs now, with the way to end it. */
interface Begun {
  readonly ferret: string;
  readonly what: YesAllows;
  readonly mark: string;
  readonly groups: Set<number>;
  readonly end: () => void;
}

const CALLED: Readonly<Record<YesAllows, string>> = { run: 'commands', terminal: 'terminals' };
const NOT_READY = 'The worker there is not ready yet. Try again in a few seconds.';

interface Grant {
  key: YesKey;
  /** What the card said, and the owner signed. */
  allows: readonly YesAllows[];
  forwardEnd: number;
  wallEnd: number;
  /** What runs under it since it was last ended: part of every mark, so an end that still looks never touches what was started after it. */
  round: number;
  groups: Set<number>;
  cancelClock: () => void;
}

/** The output of one command. */
interface Turn {
  readonly what: YesAllows;
}

interface Output {
  sent: number;
  /** Printed and not sent: past the bound, or cut off at the end. */
  dropped: number;
  /** How many of its two streams wait for the link now. */
  held: number;
  /** One of them waited since this was last looked at. */
  waited: boolean;
  /** Nothing more is sent: what still comes is counted. */
  cut: boolean;
  /** Its end was told: what still comes is let go. */
  told: boolean;
}

/** One per program: the grants, what ran and what runs are the worker's, not one link's. */
export class CommandServer {
  readonly #grants = new Map<string, Grant>();
  readonly #ran = new Set<string>();
  readonly #links = new Set<ServedLink>();
  readonly #begun = new Set<Begun>();
  /** How many run now, of each kind. */
  readonly running = { run: 0, terminal: 0 };
  #rounds = 0;

  constructor(readonly ports: CommandServerPorts) {}

  /** Serves one link's lane. Returns what to call when the link ends. */
  serve(lane: ByteLink): () => void {
    const link = new ServedLink(this, lane);
    this.#links.add(link);
    return () => link.stop();
  }

  grantOf(ferret: string): Grant | undefined {
    const grant = this.#grants.get(ferret);
    return grant !== undefined && this.leftMs(grant) > 0 ? grant : undefined;
  }

  /** The earlier of the two clocks: one stands still while the computer sleeps, the other can be put back. */
  leftMs(grant: Grant): number {
    return Math.min(grant.forwardEnd - this.ports.forward(), grant.wallEnd - this.ports.wall());
  }

  /** Why nothing of this kind may begin for a ferret now; `undefined` when it may. */
  refusal(ferret: string, what: YesAllows): string | undefined {
    const grant = this.grantOf(ferret);
    if (grant === undefined)
      return 'This computer knows of no yes for this ferret: its time is over, or the worker was started again. Ask anew.';
    if (!grant.allows.includes(what)) return `The yes for this ferret does not cover ${CALLED[what]}. Ask anew.`;
    return this.ports.processes.ready() ? undefined : NOT_READY;
  }

  /**
   * Puts one thing under a ferret's grant. `end` is called for every end there is: its time, the owner's, the link's, a yes that covers less.
   * It may come more than once, and while the thing is still being started. `undefined`: it may not begin, or `id` was there before.
   */
  begin(ferret: string, what: YesAllows, id: string, end: () => void): Under | undefined {
    const grant = this.grantOf(ferret);
    if (grant === undefined || this.refusal(ferret, what) !== undefined || !this.#firstTime(id)) return undefined;
    const { groups } = grant;
    let ended = false;
    const mark = `${this.#markOf(ferret, grant)}${id}`;
    const begun: Begun = {
      ferret,
      what,
      mark,
      groups: new Set(),
      end: () => {
        ended = true;
        end();
      },
    };
    this.#begun.add(begun);
    return {
      mark,
      hold: group => {
        groups.add(group);
        begun.groups.add(group);
        this.ports.processes.hold(group);
      },
      stands: () => !ended && this.grantOf(ferret) === grant && grant.allows.includes(what),
      done: () => void this.#begun.delete(begun),
    };
  }

  /** From now on, for so many minutes. A second yes for the same ferret sets a new end for what runs already, and ends what it does not cover. */
  allow(ferret: string, minutes: number, key: YesKey, allows: readonly YesAllows[]): number {
    const lifeMs = minutes * 60_000;
    const ends = { key, allows, forwardEnd: this.ports.forward() + lifeMs, wallEnd: this.ports.wall() + lifeMs };
    const known = this.#grants.get(ferret);
    if (known !== undefined) {
      Object.assign(known, ends);
      for (const one of this.#begun) if (one.ferret === ferret && !allows.includes(one.what)) this.#end(one);
    } else {
      const grant: Grant = { ...ends, round: this.#nextRound(), groups: new Set(), cancelClock: () => undefined };
      this.#grants.set(ferret, grant);
      const look = (): void => {
        this.ports.processes.forgetEmpty(grant.groups);
        const left = this.leftMs(grant);
        if (left <= 0 || !this.ports.owner.stillKnown(grant.key)) {
          this.over(ferret);
          for (const link of this.#links) link.tellOver(ferret);
        } else grant.cancelClock = this.ports.after(Math.min(left, CLOCK_EVERY_MS), look);
      };
      look();
    }
    return lifeMs;
  }

  over(ferret: string): void {
    const grant = this.#grants.get(ferret);
    if (grant === undefined) return;
    this.#grants.delete(ferret);
    grant.cancelClock();
    this.endWhatRuns(ferret, grant);
  }

  /** This worker stops: every grant is over, and nothing of it keeps the program from ending. */
  close(): void {
    for (const ferret of [...this.#grants.keys()]) this.over(ferret);
  }

  /** Ends every grant the daemon does not name. */
  onlyThese(ferrets: readonly string[]): void {
    for (const ferret of [...this.#grants.keys()]) if (!ferrets.includes(ferret)) this.over(ferret);
  }

  /** Ends the processes of a grant and leaves the grant. */
  endWhatRuns(ferret: string, grant: Grant): void {
    for (const one of this.#begun) if (one.ferret === ferret) this.#end(one);
    const [mark, groups] = [this.#markOf(ferret, grant), grant.groups];
    grant.round = this.#nextRound();
    grant.groups = new Set();
    void this.#endMarked(mark, groups);
  }

  /** One that fails to end keeps nobody else from it, and its own processes are ended by its mark: under a yes that only covers less nothing else would. */
  #end(one: Begun): void {
    try {
      one.end();
    } catch (reason) {
      this.ports.say(`One of the ${CALLED[one.what]} here could not be told to end: ${String(reason)}`);
      void this.#endMarked(one.mark, one.groups);
    }
  }

  async #endMarked(mark: string, groups: Iterable<number>): Promise<void> {
    if (!(await this.ports.processes.end(mark, groups)))
      this.ports.say('Something that was started here runs on as another user; this worker may not end it.');
  }

  left(link: ServedLink): void {
    this.#links.delete(link);
    for (const [ferret, grant] of this.#grants) this.endWhatRuns(ferret, grant);
  }

  #markOf(ferret: string, grant: Pick<Grant, 'round'>): string {
    return `${this.ports.own}.${ferret}.${grant.round}.`;
  }

  #nextRound(): number {
    this.#rounds += 1;
    return this.#rounds;
  }

  #firstTime(id: string): boolean {
    if (this.#ran.has(id)) return false;
    this.#ran.add(id);
    for (const oldest of this.#ran) {
      if (this.#ran.size <= IDS_KEPT) break;
      this.#ran.delete(oldest);
    }
    return true;
  }
}

class ServedLink {
  readonly #frames: FrameLink<CommandHostFrame, CommandWorkerFrame>;
  /** By channel: ends this one command; harmless more than once, and while it is still being started. */
  readonly #running = new Map<number, () => void>();
  /** The live terminals among them, once they have started. */
  readonly #terminals = new Map<number, TerminalChild>();
  /** Who has output for the link, in the order it came. Kept to while a live terminal is open. */
  readonly #line: Turn[] = [];
  #last: { readonly what: YesAllows; readonly at: number } | undefined;
  #over = false;

  constructor(
    private readonly server: CommandServer,
    lane: ByteLink,
  ) {
    this.#frames = new FrameLink<CommandHostFrame, CommandWorkerFrame>(lane, CommandHostFrameSchema);
    this.#frames.onFrame(frame => this.#hear(frame));
    this.#frames.onEnd(() => this.stop());
  }

  stop(): void {
    if (this.#over) return;
    this.#over = true;
    if (this.#running.size > 0)
      this.server.ports.say(`The link ended, and with it ${this.#running.size} command(s) here.`);
    // Each one's own end, guarded, and then whatever carries a mark.
    this.server.left(this);
  }

  tellOver(ferret: string): void {
    this.#frames.send({ t: 'over', ferret });
  }

  #hear(frame: CommandHostFrame): void {
    if (frame.t === 'live') {
      this.server.onlyThese(frame.ferrets);
      // And the other way round: a grant that went with this program's last start is told as over, so nobody counts on it there.
      for (const ferret of frame.ferrets) if (this.server.grantOf(ferret) === undefined) this.tellOver(ferret);
    } else if (frame.t === 'over') this.server.over(frame.ferret);
    else if (frame.t === 'stop') this.#running.get(frame.ch)?.();
    // Typed on its way while it ended: that is no fault, and it goes nowhere.
    else if (frame.t === 'in') this.#terminals.get(frame.ch)?.write(Buffer.from(frame.b64, 'base64'));
    else if (frame.t === 'size') this.#terminals.get(frame.ch)?.resize(frame.cols, frame.rows);
    else
      void (frame.t === 'run' || frame.t === 'open' ? this.#run(frame) : this.#press(frame)).catch(() => {
        this.server.ports.say('Something went wrong with what the daemon asked for, so the link is ended.');
        this.#frames.close();
      });
  }

  async #press(frame: Extract<CommandHostFrame, { t: 'number' | 'yes' | 'reaches' }>): Promise<void> {
    const { owner, say } = this.server.ports;
    const { press } = frame;
    if (frame.t === 'number') {
      const said = await owner.number(press);
      this.#frames.send({ t: 'number', press, ...said });
      return;
    }
    if (frame.t === 'reaches') {
      const kept = await owner.change(press, frame.next, frame.proof);
      this.#frames.send(kept.ok ? { t: 'kept', press } : { t: 'denied', press, sentence: kept.sentence });
      return;
    }
    const { ferret, minutes, why, allows } = frame;
    const yes = await owner.run(
      press,
      { ferret, minutes, why, ...(allows === undefined ? {} : { allows }) },
      frame.proof,
    );
    if (!yes.ok) {
      say('A yes was refused: it was not signed by a passkey this worker knows, or not over what it says of itself.');
      this.#frames.send({ t: 'denied', press, sentence: yes.sentence });
      return;
    }
    // The link went while the signature was checked: the daemon will never hear of it, so there is no grant.
    if (this.#over) return;
    const leftMs = this.server.allow(ferret, minutes, yes.key, yes.allows);
    say(
      `The owner let ferret ${ferret} use this computer for ${minutes} minutes: ${yes.allows.map(each => CALLED[each]).join(', ')}.`,
    );
    this.#frames.send({ t: 'granted', press, leftMs });
  }

  /** One command, or one live terminal: both begin under the grant, are counted, and end in the same ways. */
  async #run(frame: Extract<CommandHostFrame, { t: 'run' | 'open' }>): Promise<void> {
    const { ch, id, ferret, dir } = frame;
    const what = frame.t === 'run' ? 'run' : 'terminal';
    const { server } = this;
    const { processes } = server.ports;
    const refuse = (sentence: string): void =>
      void this.#frames.send({ t: 'refused', ch, sentence: sentence.slice(0, SENTENCE_MAX) });
    const no = server.refusal(ferret, what);
    if (no !== undefined) return refuse(no);
    const words = commandWordsRefusal(frame.t === 'run' ? frame.argv : ['shell'], dir);
    if (words !== undefined) return refuse(words);
    const most = what === 'run' ? MAX_COMMANDS : MAX_TERMINALS;
    if (server.running[what] >= most)
      return refuse(`${most} ${CALLED[what]} run there already. Wait until one has ended.`);
    let group: number | undefined;
    let asked = false;
    let ending: Promise<boolean> | undefined;
    let tellEnd = (): void => undefined;
    const toldToEnd = new Promise<void>(done => {
      tellEnd = done;
    });
    let cannotEnd: (exit: CommandExit) => void = () => undefined;
    // What may not be signalled is not waited for either: its end is told as it is.
    const beyondUs = new Promise<CommandExit>(done => {
      cannotEnd = done;
    });
    const end = (): void => {
      asked = true;
      tellEnd();
      if (group === undefined) return;
      ending ??= processes.end(mark, [group]).then(all => {
        if (!all) cannotEnd({ code: null });
        return all;
      });
      // After the first look above: what the shell started has lost its parent once the shell is gone.
      this.#terminals.get(ch)?.hangUp();
    };
    const under = this.#running.has(ch) ? undefined : server.begin(ferret, what, id, end);
    if (under === undefined) return refuse('This was sent before. It is never run twice.');
    const { mark } = under;
    this.#running.set(ch, end);
    server.running[what] += 1;
    try {
      const where = { mark, ...(dir === undefined ? {} : { dir }) };
      const started =
        frame.t === 'run'
          ? await processes.start({ argv: frame.argv, ...where })
          : await processes.open({ cols: frame.cols, rows: frame.rows, ...where });
      if (!started.ok) return refuse(started.sentence);
      const { child } = started;
      if (isTerminal(child)) this.#terminals.set(ch, child);
      group = child.group;
      under.hold(group);
      this.#frames.send({ t: 'started', ch });
      // Ended while it was being started: a stop, the time, the link.
      if (asked || this.#over || !under.stands()) end();
      const count: Output = { sent: 0, dropped: 0, held: 0, waited: false, cut: false, told: false };
      const pumps = Promise.all([
        this.#pump(ch, 1, child.stdout, count, what),
        this.#pump(ch, 2, child.stderr, count, what),
      ]);
      const exit = await Promise.race([child.exited, beyondUs]);
      await this.#lastOutput(pumps, count, () => asked, toldToEnd);
      const all = ending === undefined ? undefined : await ending;
      const left = all === undefined ? processes.left(mark, group) : all ? undefined : 'theirs';
      count.told = true;
      this.#frames.send({
        t: 'ended',
        ch,
        code: exit.code,
        ...(exit.signal === undefined ? {} : { signal: exit.signal }),
        dropped: count.dropped,
        ...(left === undefined ? {} : { left }),
      });
    } finally {
      under.done();
      this.#running.delete(ch);
      this.#terminals.delete(ch);
      server.running[what] -= 1;
    }
  }

  /**
   * The last output of a command that has ended. All it printed is sent, however slow the link; what it left running may hold the streams
   * open, so a second in which nothing of ours waits is enough. One that was ENDED is not waited for: what the link has not taken by then
   * is counted and not sent.
   */
  async #lastOutput(
    pumps: Promise<unknown>,
    count: Output,
    wasEnded: () => boolean,
    ending: Promise<void>,
  ): Promise<void> {
    let done = false;
    void pumps.then(() => {
      done = true;
    });
    for (;;) {
      const ended = wasEnded();
      if (ended && count.held > 0) break;
      count.waited = count.held > 0;
      await Promise.race([pumps, this.#pause(LAST_OUTPUT_MS), ...(ended ? [] : [ending])]);
      if (done || this.#over) return;
      // Ended in this second: looked at anew, and what it still prints at its end has a second of its own.
      if (!ended && wasEnded()) continue;
      if (ended || !count.waited) break;
    }
    if (count.held === 0) return;
    count.cut = true;
    await Promise.race([pumps, this.#pause(LAST_OUTPUT_MS)]);
  }

  /** One stream, to its end. Past the bound, and once the end was told, it is still read (and let go), so nothing there stands still. */
  async #pump(ch: number, fd: 1 | 2, stream: AsyncIterable<Uint8Array>, count: Output, what: YesAllows): Promise<void> {
    // A terminal stands for hours and is looked at now: no end to all it prints, and little of it waits for a slow link.
    const most = what === 'run' ? COMMAND_OUTPUT_MAX_BYTES : Number.POSITIVE_INFINITY;
    try {
      for await (const chunk of stream) {
        if (count.told) continue;
        const kept = chunk.subarray(0, count.cut ? 0 : Math.max(0, most - count.sent));
        count.sent += kept.length;
        count.dropped += chunk.length - kept.length;
        for (let at = 0; at < kept.length; ) {
          await this.#room(count, what);
          if (count.cut) {
            count.dropped += kept.length - at;
            break;
          }
          const part = kept.subarray(at, at + (this.#terminals.size > 0 ? TURN_BYTES : COMMAND_CHUNK_BYTES));
          at += part.length;
          this.#frames.send({ t: 'out', ch, fd, b64: Buffer.from(part).toString('base64') });
        }
      }
    } catch {
      // The stream broke: what came before it was sent.
    }
  }

  /**
   * Waits until the link takes more. While a live terminal is open everybody has one turn after the other, or a command that prints without
   * end would hold the link for itself until its bound is reached.
   */
  async #room(count: Output, what: YesAllows): Promise<void> {
    const mine: Turn = { what };
    this.#line.push(mine);
    if (!this.#takes(mine)) {
      count.held += 1;
      count.waited = true;
      while (!this.#over && !count.cut && !this.#takes(mine)) await this.#pause(WAIT_MS);
      count.held -= 1;
    }
    this.#line.splice(this.#line.indexOf(mine), 1);
    this.#last = { what, at: this.server.ports.forward() };
  }

  #takes(mine: Turn): boolean {
    if (this.#terminals.size === 0) return this.#frames.waitingBytes <= WAITING_MAX_BYTES;
    // A terminal goes before every command, and after its turn a command that waits has one.
    const first = this.#last?.what === 'terminal' ? 'run' : 'terminal';
    if ((this.#line.find(one => one.what === first) ?? this.#line[0]) !== mine) return false;
    if (this.#frames.bufferedBytes <= TURN_WAITING_MAX_BYTES) return true;
    return this.#frames.waitingBytes === 0 && this.server.ports.forward() - (this.#last?.at ?? 0) >= TURN_AFTER_MS;
  }

  #pause(ms: number): Promise<void> {
    return new Promise(done => void this.server.ports.after(ms, done));
  }
}
