import type { Cancel, Clock, Log } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  type CommandWorker,
  FrameLink,
  LINK_CLOSES,
  type RemoteCommand,
  type RemoteCommandEnd,
  type RemoteCommandEvents,
  type RemoteCommandsApi,
  type RemoteCommandSpec,
  type RemoteTerminal,
  type RemoteTerminalSpec,
  type WorkerSaid,
} from '../../contract/index.ts';
import {
  COMMAND_OUTPUT_MAX_BYTES,
  type CommandHostFrame,
  type CommandWorkerFrame,
  CommandWorkerFrameSchema,
  commandWordsRefusal,
  MAX_COMMANDS,
  MAX_TERMINALS,
  TERMINAL_INPUT_MAX_BYTES,
} from '../../contract/command-wire.ts';
import type { LiveWorker, WorkerRegistry } from './registry.ts';

/** How long a worker has to answer a press, or to say that a command started. */
const ANSWER_DEADLINE_MS = 10_000;
/** What was printed there before stands in front of the answer, and over a slow link that takes a while. It is a stranger, so not for ever. */
const ANSWER_BEHIND_OUTPUT_MS = 120_000;
/** For a press of the owner's. Shorter, for what is written down of other presses waits behind it. */
const PRESS_BEHIND_OUTPUT_MS = 50_000;
/** A worker tries again after a minute at the latest, and a link takes some seconds. */
const COMES_BACK_MS = 90_000;

interface Live {
  readonly what: 'run' | 'terminal';
  readonly events: RemoteCommandEvents;
  readonly done: (end: RemoteCommandEnd) => void;
  cancelDeadline: () => void;
  started: boolean;
  bytes: number;
}
type Answer = Extract<CommandWorkerFrame, { t: 'number' | 'granted' | 'kept' | 'denied' }>;

const refused = (sentence: string): RemoteCommandEnd => ({ kind: 'refused', sentence });
const handle = (ended: Promise<RemoteCommandEnd>, stop: () => void = () => undefined): RemoteCommand => ({
  ended,
  stop,
});

/** A terminal that never was: what is typed goes nowhere. */
const typed = (command: RemoteCommand): RemoteTerminal => ({
  ...command,
  write: () => undefined,
  resize: () => undefined,
});
const inBounds = (size: number): number => Math.min(1_000, Math.max(1, Math.trunc(size) || 1));

/**
 * One link's commands lane. THE WORKER IS A STRANGER HERE: what it sends is read by a strict shape, counted, and taken only for
 * something this side asked; anything else ends the link. What ran and what did not is never mixed up: nothing was sent, or the worker
 * said it did not run (`refused`); or it went out and no end came back (`lost`), which is never sent again.
 */
class LinkCommands {
  readonly #frames: FrameLink<CommandWorkerFrame, CommandHostFrame>;
  readonly #live = new Map<number, Live>();
  readonly #presses = new Map<string, (answer: Answer | undefined) => void>();
  #next = 1;
  #over = false;
  /** Counts what came on this lane. */
  #came = 0;
  reaches: string;

  constructor(
    readonly worker: LiveWorker & { readonly commands: NonNullable<LiveWorker['commands']> },
    private readonly clock: Pick<Clock, 'after'>,
    grants: readonly string[] | undefined,
    private readonly tell: { readonly gone: () => void; readonly over: (ferret: string) => void },
  ) {
    this.reaches = worker.commands.reaches;
    this.#frames = new FrameLink<CommandWorkerFrame, CommandHostFrame>(
      worker.lane('commands'),
      CommandWorkerFrameSchema,
    );
    this.#frames.onFrame(frame => this.#hear(frame));
    this.#frames.onEnd(why => this.#end(why));
    if (grants !== undefined) this.only(grants);
  }

  /** Says whose grants still run; the worker ends every other one. */
  only(ferrets: readonly string[]): void {
    this.#frames.send({ t: 'live', ferrets: [...ferrets] });
  }

  over(ferret: string): boolean {
    return this.#frames.send({ t: 'over', ferret });
  }

  /** One press: what is sent, and the one answer that belongs to it. */
  async ask(frame: Extract<CommandHostFrame, { press: string }>): Promise<Answer | undefined> {
    if (this.#over || this.#presses.has(frame.press)) return undefined;
    return await new Promise(resolve => {
      const cancel = this.#unanswered(PRESS_BEHIND_OUTPUT_MS, () => answered(undefined));
      const answered = (answer: Answer | undefined): void => {
        cancel();
        this.#presses.delete(frame.press);
        resolve(answer);
      };
      this.#presses.set(frame.press, answered);
      if (!this.#frames.send(frame)) answered(undefined);
    });
  }

  run(spec: RemoteCommandSpec, events: RemoteCommandEvents, allowed: () => boolean): RemoteCommand {
    const words = commandWordsRefusal(spec.argv, spec.dir);
    if (words !== undefined) return handle(Promise.resolve(refused(words)));
    const { id, ferret, argv, dir } = spec;
    return this.#start('run', events, allowed, ch => ({
      t: 'run',
      ch,
      id,
      ferret,
      argv: [...argv],
      ...(dir === undefined ? {} : { dir }),
    }));
  }

  terminal(spec: RemoteTerminalSpec, events: RemoteCommandEvents, allowed: () => boolean): RemoteTerminal {
    const { id, ferret, dir } = spec;
    const sized = (cols: number, rows: number) => ({ cols: inBounds(cols), rows: inBounds(rows) });
    // An older worker knows no such frame, and one it does not know ends the whole link.
    if (!this.worker.commands.can.includes('terminal'))
      return typed(handle(Promise.resolve(refused('The worker there takes no terminals yet.'))));
    const words = commandWordsRefusal(['shell'], dir);
    if (words !== undefined) return typed(handle(Promise.resolve(refused(words))));
    let at: number | undefined;
    // The worker has nothing to type into before it says `started`: until then it waits here, in its order.
    let waiting: (() => void)[] | undefined = [];
    const started = (): void => {
      const all = waiting ?? [];
      waiting = undefined;
      for (const send of all) send();
      events.started?.();
    };
    const sendIn = (frame: (ch: number) => CommandHostFrame): void => {
      const send = (): void => void (at !== undefined && this.#live.has(at) && this.#frames.send(frame(at)));
      if (waiting === undefined) send();
      else waiting.push(send);
    };
    const running = this.#start('terminal', { ...events, started }, allowed, ch => {
      at = ch;
      return { t: 'open', ch, id, ferret, ...sized(spec.cols, spec.rows), ...(dir === undefined ? {} : { dir }) };
    });
    return {
      ...running,
      write: bytes => {
        for (let from = 0; from < bytes.length; from += TERMINAL_INPUT_MAX_BYTES) {
          const b64 = Buffer.from(bytes.subarray(from, from + TERMINAL_INPUT_MAX_BYTES)).toString('base64');
          sendIn(ch => ({ t: 'in', ch, b64 }));
        }
      },
      resize: (cols, rows) => sendIn(ch => ({ t: 'size', ch, ...sized(cols, rows) })),
    };
  }

  #start(
    what: Live['what'],
    events: RemoteCommandEvents,
    allowed: () => boolean,
    frame: (ch: number) => CommandHostFrame,
  ): RemoteCommand {
    const [most, called] = what === 'run' ? [MAX_COMMANDS, 'commands'] : [MAX_TERMINALS, 'terminals'];
    if ([...this.#live.values()].filter(live => live.what === what).length >= most)
      return handle(Promise.resolve(refused(`${most} ${called} run there already. Wait until one has ended.`)));
    if (this.#over) return handle(Promise.resolve(refused('That computer is not connected.')));
    // The last word, with no await between it and the write.
    if (!allowed()) return handle(Promise.resolve(refused(`Nothing allows ${called} there any more.`)));
    const ch = this.#next++;
    const stop = (): void => void (this.#live.has(ch) && this.#frames.send({ t: 'stop', ch }));
    const ended = new Promise<RemoteCommandEnd>(done => {
      const live: Live = { what, events, done, started: false, bytes: 0, cancelDeadline: () => undefined };
      this.#live.set(ch, live);
      live.cancelDeadline = this.#unanswered(ANSWER_BEHIND_OUTPUT_MS, () => {
        // Not one word about it: it may run or not. It is stopped in case it does, and its channel stays ours until the worker answers.
        stop();
        done({
          kind: 'lost',
          started: false,
          sentence: 'That computer did not answer in time, so it is not known whether the command ran.',
        });
      });
      this.#frames.send(frame(ch));
    });
    return handle(ended, stop);
  }

  /** Calls `late` when no answer came. As long as something comes, the answer may stand behind it. Returns what ends the wait. */
  #unanswered(most: number, late: () => void): () => void {
    let cancel: () => void;
    const tenSeconds = (gone: number): void => {
      const before = this.#came;
      cancel = this.clock.after(milliseconds(ANSWER_DEADLINE_MS), () => {
        const all = gone + ANSWER_DEADLINE_MS;
        if (this.#came !== before && all < most) tenSeconds(all);
        else late();
      });
    };
    tenSeconds(0);
    return () => cancel();
  }

  #hear(frame: CommandWorkerFrame): void {
    this.#came += 1;
    if (frame.t === 'over') {
      this.tell.over(frame.ferret);
      return;
    }
    if ('press' in frame) {
      if (frame.t === 'number') this.reaches = frame.reaches;
      // A late answer to a press that ran out is nobody's; it is not a fault.
      this.#presses.get(frame.press)?.(frame);
      return;
    }
    const live = this.#live.get(frame.ch);
    if (live === undefined) {
      this.#fault();
      return;
    }
    if (frame.t === 'out') {
      const bytes = new Uint8Array(Buffer.from(frame.b64, 'base64'));
      live.bytes += bytes.length;
      if (live.started && (live.what === 'terminal' || live.bytes <= COMMAND_OUTPUT_MAX_BYTES))
        live.events.output(frame.fd, bytes);
      else this.#fault();
      return;
    }
    if (frame.t === 'started') {
      if (live.started) {
        this.#fault();
        return;
      }
      live.started = true;
      live.cancelDeadline();
      live.events.started?.();
      return;
    }
    live.cancelDeadline();
    this.#live.delete(frame.ch);
    if (frame.t === 'refused') live.done(refused(frame.sentence));
    else {
      const { code, signal, dropped, left } = frame;
      live.done({
        kind: 'ended',
        code,
        dropped,
        ...(signal === undefined ? {} : { signal }),
        ...(left === undefined ? {} : { left }),
      });
    }
  }

  #fault(): void {
    this.worker.end(LINK_CLOSES.badChannel);
  }

  #end(why: string): void {
    this.#over = true;
    this.tell.gone();
    for (const answered of [...this.#presses.values()]) answered(undefined);
    for (const live of this.#live.values()) {
      live.cancelDeadline();
      live.done({
        kind: 'lost',
        started: live.started,
        sentence: live.started
          ? 'The link to that computer was lost while the command ran. It is ended there; how far it got is not known.'
          : 'The link to that computer was lost, so it is not known whether the command ran.',
      });
    }
    this.#live.clear();
    this.worker.end({ code: LINK_CLOSES.badChannel.code, reason: why.slice(0, 200) });
  }
}

const offersCommands = (
  worker: LiveWorker,
): worker is LiveWorker & { readonly commands: NonNullable<LiveWorker['commands']> } => worker.commands !== undefined;

/** The commands half of {@link RemotesApi}, over every link that offered it AND came by the relay. */
export class RemoteCommands implements RemoteCommandsApi {
  readonly #links = new Map<string, LinkCommands>();
  readonly #heardOver = new Set<(worker: string, ferret: string) => void>();
  readonly #comingBack = new Map<string, { readonly name: string; readonly forget: Cancel }>();
  #grantsOn: ((worker: string) => readonly string[]) | undefined;

  constructor(
    private readonly registry: WorkerRegistry,
    private readonly clock: Pick<Clock, 'after'>,
    log: Log,
  ) {
    registry.onLinked(worker => {
      this.forget(worker.id);
      if (!offersCommands(worker)) {
        // It offered no commands and was sent none: bytes here are a worker that does not keep to the wire.
        worker.lane('commands').onData(() => worker.end(LINK_CLOSES.badChannel));
        return;
      }
      if (!worker.relay) {
        log.warn('a worker offers commands on a link that did not come through the relay; none are sent', {
          worker: worker.id,
        });
        return;
      }
      const link: LinkCommands = new LinkCommands(worker, this.clock, this.#grantsOn?.(worker.id), {
        gone: () => {
          if (this.#links.get(worker.id) !== link) return;
          this.#links.delete(worker.id);
          this.forget(worker.id);
          const forget = this.clock.after(milliseconds(COMES_BACK_MS), () => this.#comingBack.delete(worker.id));
          this.#comingBack.set(worker.id, { name: worker.name, forget });
        },
        over: ferret => {
          for (const listener of [...this.#heardOver]) listener(worker.id, ferret);
        },
      });
      this.#links.set(worker.id, link);
    });
  }

  workers(): readonly CommandWorker[] {
    return this.registry.live().flatMap(worker =>
      offersCommands(worker)
        ? [
            {
              ...worker.commands,
              reaches: this.#links.get(worker.id)?.reaches ?? worker.commands.reaches,
              id: worker.id,
              name: worker.name,
              relay: worker.relay,
            },
          ]
        : [],
    );
  }

  comingBack(): readonly Pick<CommandWorker, 'id' | 'name'>[] {
    return [...this.#comingBack].map(([id, { name }]) => ({ id, name }));
  }

  /** It is here again, or was taken away for good. */
  forget(worker: string): void {
    this.#comingBack.get(worker)?.forget();
    this.#comingBack.delete(worker);
  }

  run(worker: string, spec: RemoteCommandSpec, events: RemoteCommandEvents, allowed: () => boolean): RemoteCommand {
    const link = this.#links.get(worker);
    return link === undefined ? handle(Promise.resolve(refused(this.#away(worker)))) : link.run(spec, events, allowed);
  }

  terminal(
    worker: string,
    spec: RemoteTerminalSpec,
    events: RemoteCommandEvents,
    allowed: () => boolean,
  ): RemoteTerminal {
    return (
      this.#links.get(worker)?.terminal(spec, events, allowed) ??
      typed(handle(Promise.resolve(refused(this.#away(worker)))))
    );
  }

  over(worker: string, ferret: string): boolean {
    return this.#links.get(worker)?.over(ferret) ?? false;
  }

  grantsOn(answer: (worker: string) => readonly string[]): Cancel {
    this.#grantsOn = answer;
    for (const [worker, link] of this.#links) link.only(answer(worker));
    return () => {
      if (this.#grantsOn === answer) this.#grantsOn = undefined;
    };
  }

  onOver(listener: (worker: string, ferret: string) => void): Cancel {
    this.#heardOver.add(listener);
    return () => this.#heardOver.delete(listener);
  }

  async number(worker: string, press: string): ReturnType<RemoteCommandsApi['number']> {
    return await this.#press(worker, { t: 'number', press }, answer =>
      answer.t === 'number'
        ? { number: answer.number, name: answer.name, user: answer.user, reaches: answer.reaches }
        : undefined,
    );
  }

  async yes(worker: string, yes: Parameters<RemoteCommandsApi['yes']>[1]): ReturnType<RemoteCommandsApi['yes']> {
    const { allows, ...asked } = yes;
    const frame = { t: 'yes', ...asked, ...(allows === undefined ? {} : { allows: [...allows] }) } as const;
    return await this.#press(worker, frame, answer => (answer.t === 'granted' ? { leftMs: answer.leftMs } : undefined));
  }

  async reaches(
    worker: string,
    change: Parameters<RemoteCommandsApi['reaches']>[1],
  ): ReturnType<RemoteCommandsApi['reaches']> {
    const said = await this.#press(worker, { t: 'reaches', ...change }, answer =>
      answer.t === 'kept' ? {} : undefined,
    );
    const link = this.#links.get(worker);
    if (said.kind === 'ok' && link !== undefined) link.reaches = change.next;
    return said;
  }

  async #press<T extends object>(
    worker: string,
    frame: Extract<CommandHostFrame, { press: string }>,
    read: (answer: Answer) => T | undefined,
  ): Promise<WorkerSaid<T>> {
    const link = this.#links.get(worker);
    if (link === undefined) return { kind: 'away', sentence: this.#away(worker) };
    const answer = await link.ask(frame);
    if (answer?.t === 'denied') return { kind: 'denied', sentence: answer.sentence };
    const read_ = answer === undefined ? undefined : read(answer);
    return read_ === undefined
      ? { kind: 'lost', sentence: 'That computer did not answer. Look at it again, then press again.' }
      : { kind: 'ok', ...read_ };
  }

  /** No name in it: what a worker calls itself is not what it is known by here. */
  #away(worker: string): string {
    const live = this.registry.get(worker);
    if (live === undefined) return 'That computer is not connected.';
    if (live.commands === undefined)
      return 'That computer does not take commands. Its worker is started without "terminal".';
    return 'That computer did not come through the relay, and commands are sent on no other link.';
  }
}
