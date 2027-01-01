import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { type CommandChild, type CommandExit, commandEnvironment } from './child.ts';

/**
 * ONE LIVE TERMINAL AS A PROCESS: the login shell of the user this worker runs as, on a real terminal, with the mark of its grant. Which
 * shell that is, is this computer's own fact and never the daemon's word.
 */

export interface TerminalSpec {
  readonly cols: number;
  readonly rows: number;
  readonly dir?: string;
  readonly mark: string;
}

export interface TerminalChild extends CommandChild {
  write(bytes: Uint8Array): void;
  resize(cols: number, rows: number): void;
  /** Hangs up, as a closed window does. A shell with a person at it goes at this and not at a soft signal. */
  hangUp(): void;
}

export type TerminalStart =
  | { readonly ok: true; readonly child: TerminalChild }
  | { readonly ok: false; readonly sentence: string };

/** What a program there is told of the screen: one word, known on every system, never what the daemon's side says. */
const TERM = 'screen-256color';
/** The most output that waits here for a slow link. */
const WAITING_MAX_BYTES = 256 * 1024;
const LEFT_OUT = new TextEncoder().encode('\r\n[part of the output was left out: the link is slow]\r\n');
const REDRAW_MS = 50;

/**
 * What a terminal prints, on its way to a link that may be slower. A terminal can not be made to wait as a pipe can, so past the bound what
 * waits is let go, and a line stands in its place. `caughtUp` is called once what came after such a gap has been taken.
 */
export class TerminalOutput implements AsyncIterable<Uint8Array> {
  #waiting: Uint8Array[] = [];
  #bytes = 0;
  #gap = false;
  #over = false;
  #wake = (): void => undefined;

  constructor(private readonly caughtUp: () => void) {}

  add(chunk: Uint8Array): void {
    if (this.#over) return;
    let kept = chunk;
    if (this.#bytes + chunk.length > WAITING_MAX_BYTES) {
      this.#waiting = [LEFT_OUT];
      this.#bytes = LEFT_OUT.length;
      this.#gap = true;
      kept = chunk.subarray(Math.max(0, chunk.length - WAITING_MAX_BYTES / 2));
    }
    this.#waiting.push(kept.slice());
    this.#bytes += kept.length;
    this.#wake();
  }

  end(): void {
    this.#over = true;
    this.#wake();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
    for (;;) {
      if (this.#waiting.length > 0) {
        // All that waits, at once: many small prints are one frame.
        const next = Buffer.concat(this.#waiting);
        this.#waiting = [];
        this.#bytes = 0;
        yield next;
        if (this.#gap && this.#bytes === 0) {
          this.#gap = false;
          this.caughtUp();
        }
        continue;
      }
      if (this.#over) return;
      await new Promise<void>(done => {
        this.#wake = done;
      });
    }
  }
}

async function* nothing(): AsyncGenerator<Uint8Array> {
  // A terminal has one stream.
}

export async function startTerminal(
  spec: TerminalSpec,
  env: Readonly<Record<string, string | undefined>>,
  home: string,
  shell: string,
): Promise<TerminalStart> {
  const dir = resolve(home, spec.dir ?? '.');
  try {
    if (!statSync(dir).isDirectory()) return { ok: false, sentence: `${dir} is not a folder there.` };
  } catch {
    return { ok: false, sentence: `There is no folder ${dir} there, or this worker may not open it.` };
  }
  const size = { cols: spec.cols, rows: spec.rows };
  const redraw = (): void => {
    // A program that draws the whole screen does so again when the size changes.
    if (terminal.closed) return;
    terminal.resize(size.cols, Math.max(1, size.rows - 1));
    setTimeout(() => {
      if (!terminal.closed) terminal.resize(size.cols, size.rows);
    }, REDRAW_MS);
  };
  const output = new TerminalOutput(redraw);
  const terminal = new Bun.Terminal({
    ...size,
    name: TERM,
    data: (_terminal, bytes) => output.add(bytes),
    exit: () => output.end(),
  });
  try {
    const child = Bun.spawn([shell, '-l'], {
      cwd: dir,
      env: { ...commandEnvironment(env, spec.mark), TERM },
      terminal,
      // A session of its own, and only then is this terminal its own too: without it no Ctrl-C and no change of size reaches what runs in it.
      detached: true,
    });
    const exited = child.exited.then((): CommandExit => {
      const { signalCode } = child;
      return signalCode === null ? { code: child.exitCode } : { code: null, signal: String(signalCode) };
    });
    return {
      ok: true,
      child: {
        stdout: output,
        stderr: nothing(),
        exited,
        group: child.pid,
        write: bytes => {
          if (!terminal.closed) terminal.write(bytes);
        },
        resize: (cols, rows) => {
          Object.assign(size, { cols, rows });
          if (!terminal.closed) terminal.resize(cols, rows);
        },
        hangUp: () => {
          if (!terminal.closed) terminal.close();
          output.end();
        },
      },
    };
  } catch {
    terminal.close();
    return { ok: false, sentence: `The shell ${shell} could not be started there.` };
  }
}
