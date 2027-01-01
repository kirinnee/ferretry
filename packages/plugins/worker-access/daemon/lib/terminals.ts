import type { Cancel, FerretId, SocketDownstream, SocketFrame, SocketHandler } from '@ferretry/kernel/contract';
import type { RemoteCommandsApi, RemoteTerminal } from '@ferretry/plugin-remotes/contract';
import type { TerminalsApi } from '@ferretry/plugin-terminals/contract';
import {
  calledOf,
  type LineFromPane,
  LineFromPaneSchema,
  type LineToPane,
  terminalOverTold,
  type RunEnd,
  type TerminalAnswer,
  type TerminalRequest,
  type WorkerCard,
  WORD_LASTS_MS,
} from '../../contract/index.ts';
import { holdsPlace } from './words.ts';
import type { CommandLog } from './log.ts';
import type { WorkerAccess } from './service.ts';

/** What may wait on this computer's own socket, and what may wait to be looked through. Past it the terminal ends. */
const WAITING_MAX_BYTES = 8 * 1_048_576;
/** A paste comes in parts. What follows the part before it this fast is looked through together with it. */
const ONE_PASTE_MS = 100;
const NORMAL = 1000;
const REFUSED = 1008;

export interface TerminalPorts {
  readonly commands: Pick<RemoteCommandsApi, 'terminal'>;
  /** Terminals' one call for such a pane; `undefined` while Terminals is off. */
  readonly bridge: () => TerminalsApi['bridge'];
  /** Writes a new word into a file only this user reads, and takes that file away. */
  readonly words: {
    make(): Promise<{ readonly word: string; readonly path: string }>;
    drop(path: string): Promise<void>;
  };
  readonly ferretName: (ferret: FerretId) => Promise<string>;
  readonly nowMs: () => number;
  readonly after: (ms: number, run: () => void) => Cancel;
  readonly once: () => string;
  readonly warn: (line: string) => void;
}

interface Opening {
  readonly id: string;
  readonly ferret: FerretId;
  readonly grant: { readonly ferret: FerretId; readonly worker: string };
  readonly worker: WorkerCard;
  readonly name: string;
  readonly dir?: string;
  /** The pane that showed the word. */
  line?: Line;
  /** No pane may come any more: the yes ended before one did. */
  because?: string;
}

const refused = (sentence: string) => ({ kind: 'refused', sentence }) as const;

/** Live terminals on worker computers, from this side: each is a pane here that holds no shell of this computer, and a line to the worker. */
export class WorkerTerminals {
  /** By the word. One stays until its terminal is over, so that a word shown twice is seen. */
  readonly #openings = new Map<string, Opening>();

  constructor(
    readonly ports: TerminalPorts,
    readonly access: Pick<WorkerAccess, 'under' | 'still' | 'onEnd' | 'secretsIn' | 'counted'>,
    readonly log: Pick<CommandLog, 'add'>,
  ) {
    access.onEnd((grant, because) => {
      for (const opening of this.#openings.values())
        if (opening.grant.worker === grant.worker && opening.grant.ferret === grant.ferret) {
          opening.because = because;
          opening.line?.endsBecause(because);
        }
    });
  }

  async open(ferret: FerretId, { worker: reference, name, dir }: TerminalRequest): Promise<TerminalAnswer> {
    const under = this.access.under(ferret, reference, 'terminal');
    if ('sentence' in under) return under;
    const { worker, grant } = under;
    const bridge = this.ports.bridge();
    if (bridge === undefined) return refused('Terminals are off on this machine, so none can be opened.');
    if (dir !== undefined && (holdsPlace([dir]) || (await this.access.secretsIn([dir]))?.length !== 0))
      return refused('No stored secret goes to a worker computer, and the name of the folder may hold one.');
    const { word, path } = await this.ports.words.make();
    const opening: Opening = {
      id: this.ports.once(),
      ferret,
      grant,
      worker,
      name,
      ...(dir === undefined ? {} : { dir }),
    };
    this.#openings.set(word, opening);
    const opened = await bridge(ferret, { words: ['remote', 'terminal-line', path], on: calledOf(worker), name });
    if (!opened.ok) {
      this.#openings.delete(word);
      await this.ports.words.drop(path);
      return refused(opened.error);
    }
    this.ports.after(WORD_LASTS_MS, () => {
      if (opening.line === undefined) this.#openings.delete(word);
      void this.ports.words.drop(path);
    });
    return { kind: 'opened', name, title: opened.value.title, worker: calledOf(worker) };
  }

  /** A pane comes in. It may do nothing before it has shown its word. */
  line(pane: SocketDownstream): SocketHandler {
    return new Line(this, pane);
  }

  /** The opening a word stands for, once. */
  take(word: string, line: Line): Opening | { readonly sentence: string } {
    const opening = this.#openings.get(word);
    if (opening === undefined)
      return { sentence: 'This terminal was not opened: its word is not known here, or it came too late.' };
    if (opening.line !== undefined) {
      const sentence = 'The word of this terminal was shown twice, so it was ended.';
      opening.line.endsBecause(sentence);
      return { sentence };
    }
    opening.line = line;
    return opening.because === undefined ? opening : { sentence: opening.because };
  }

  over(opening: Opening): void {
    for (const [word, each] of this.#openings) if (each === opening) this.#openings.delete(word);
  }
}

class Line implements SocketHandler {
  #opening: Opening | undefined;
  #terminal: RemoteTerminal | undefined;
  #because: string | undefined;
  #heard = false;
  #over = false;
  #stands = (): void => undefined;
  /** What is typed waits for the terminal it is typed into. */
  #typed: Promise<void> = new Promise(done => {
    this.#stands = done;
  });
  #waiting = 0;
  #before: { bytes: Uint8Array; at: number } = { bytes: new Uint8Array(), at: Number.NEGATIVE_INFINITY };
  #size: { cols: number; rows: number } | undefined;

  constructor(
    private readonly terminals: WorkerTerminals,
    private readonly pane: SocketDownstream,
  ) {}

  async open(): Promise<void> {
    this.terminals.ports.after(WORD_LASTS_MS, () => {
      if (!this.#heard) this.#end('This terminal was not opened: no word came.', REFUSED);
    });
  }

  fromClient(frame: SocketFrame): void {
    if (this.#over) return;
    if (typeof frame !== 'string') {
      // Nothing is typed anywhere before the word.
      if (this.#opening !== undefined) this.#type(bytesOf(frame));
      return;
    }
    const said = read(frame);
    if (said === undefined || (said.t === 'hello') === this.#heard) {
      this.#end('The line of this terminal said something it may not.', REFUSED);
      return;
    }
    const { cols, rows } = said;
    this.#size = { cols, rows };
    if (said.t === 'size') {
      this.#terminal?.resize(cols, rows);
      return;
    }
    this.#heard = true;
    void this.#begin(said).catch((error: unknown) => {
      this.terminals.ports.warn(`a terminal on a worker could not be opened: ${String(error)}`);
      this.#end('This terminal could not be opened.');
    });
  }

  /** The pane is gone: closed here, or its program ended. What runs there ends. */
  close(): void {
    this.#over = true;
    this.#terminal?.stop();
    if (this.#terminal === undefined && this.#opening !== undefined) this.terminals.over(this.#opening);
  }

  endsBecause(because: string): void {
    this.#because ??= because;
    if (this.#terminal === undefined) this.#end(because);
    else this.#terminal.stop();
  }

  async #begin({ word }: Extract<LineFromPane, { t: 'hello' }>): Promise<void> {
    const { ports, access, log } = this.terminals;
    const opening = this.terminals.take(word, this);
    if ('sentence' in opening) return this.#end(opening.sentence, REFUSED);
    this.#opening = opening;
    const { id, ferret, grant, worker, name, dir } = opening;
    const at = ports.nowMs();
    try {
      await log.add(worker.id, {
        format: 1,
        line: 'opened',
        run: id,
        at,
        ferret,
        ferretName: await ports.ferretName(ferret),
        grant: grant.ferret,
        terminal: name,
        ...(dir === undefined ? {} : { dir }),
      });
    } catch (error) {
      ports.warn(`a terminal on a worker could not be written down: ${String(error)}`);
      return this.#end('This terminal could not be written down, so it was not opened.');
    }
    const settled = (end: RunEnd): void => {
      this.terminals.over(opening);
      void log
        .add(worker.id, { format: 1, line: 'over', run: id, at: ports.nowMs(), end })
        .catch((error: unknown) => ports.warn(`the end of a terminal could not be written down: ${String(error)}`));
      this.#end(terminalOverTold(calledOf(worker), end));
    };
    // It was closed, or the yes ended, while it was being written down.
    if (this.#over || this.#because !== undefined)
      return settled({ kind: 'refused', sentence: this.#because ?? 'It was closed before it began.' });
    this.#say({
      t: 'said',
      line: `${calledOf(worker)}, as the user ${worker.user}. Everything typed here runs there.`,
    });
    const { cols, rows } = this.#size ?? { cols: 80, rows: 24 };
    const terminal = ports.commands.terminal(
      worker.id,
      { id, ferret: grant.ferret, cols, rows, ...(dir === undefined ? {} : { dir }) },
      { output: (_fd, bytes) => this.#out(bytes) },
      // The last look, with nothing between it and the sending.
      () => !this.#over && access.still(ferret, worker.id, 'terminal'),
    );
    this.#terminal = terminal;
    this.#stands();
    access.counted(grant, 'terminals');
    const ended = await terminal.ended;
    settled(ended.kind === 'ended' && this.#because !== undefined ? { ...ended, because: this.#because } : ended);
  }

  #out(bytes: Uint8Array): void {
    if (this.#over) return;
    if (this.pane.bufferedBytes() > WAITING_MAX_BYTES) {
      this.endsBecause('The pane here stopped reading, so it was ended.');
      return;
    }
    this.pane.send(bytes);
  }

  /** In the order it was typed. No stored secret goes there: what comes in one piece is looked through first, as a command's words are. */
  #type(bytes: Uint8Array): void {
    this.#waiting += bytes.length;
    if (this.#waiting > WAITING_MAX_BYTES) {
      this.endsBecause('Too much was typed at once, so it was ended.');
      return;
    }
    const at = this.terminals.ports.nowMs();
    this.#typed = this.#typed.then(async () => {
      const whole = at - this.#before.at < ONE_PASTE_MS ? Buffer.concat([this.#before.bytes, bytes]) : bytes;
      this.#before = { bytes: whole.subarray(-WHOLE_MAX_BYTES), at };
      const names = await this.terminals.access.secretsIn([new TextDecoder().decode(whole)]);
      this.#waiting -= bytes.length;
      if (names?.length === 0) return this.#terminal?.write(bytes);
      this.#say({
        t: 'said',
        line:
          names === undefined
            ? 'Not sent: the stored secrets could not be read.'
            : `Not sent: it holds the stored secret ${names.join(', ')}. No stored secret goes to a worker computer.`,
      });
    });
  }

  #say(frame: LineToPane): void {
    if (!this.#over) this.pane.send(JSON.stringify(frame));
  }

  #end(line: string, code = NORMAL): void {
    if (this.#over) return;
    this.#say({ t: 'over', line });
    this.#over = true;
    if (this.#opening !== undefined) this.terminals.over(this.#opening);
    this.pane.close(code, 'this terminal is over');
  }
}

/** How much of what came just before is looked through again with the next part. */
const WHOLE_MAX_BYTES = 32 * 1024;

const bytesOf = (frame: Exclude<SocketFrame, string>): Uint8Array =>
  ArrayBuffer.isView(frame)
    ? new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength).slice()
    : new Uint8Array(frame).slice();

const read = (frame: string): LineFromPane | undefined => {
  try {
    return LineFromPaneSchema.safeParse(JSON.parse(frame)).data;
  } catch {
    return undefined;
  }
};
