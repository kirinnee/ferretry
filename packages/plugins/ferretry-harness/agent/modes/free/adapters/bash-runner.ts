// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/agent.py (tool_bash) — MIT, Copyright (c) Microsoft Corporation. Changes: TypeScript on node:child_process; no hooks.
import { spawn } from 'node:child_process';
import { closeSync, openSync, readSync, statSync, writeSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import type { Masker } from '../../../tools/mask.ts';
import { bigOutputMarker, BIG_OUTPUT_LIMIT, BIG_OUTPUT_PART } from '../lib/truncate.ts';
import { withoutCommandEcho } from '../lib/bash-result.ts';
import { maskFile } from './mask-file.ts';

export interface BashRunInput {
  readonly command: string;
  readonly cwd: string;
  readonly timeoutS: number;
  /** Where the merged stdout+stderr goes (`log/outputs/t<turn>_c<k>.txt`). */
  readonly outputPath: string;
  readonly env: Readonly<Record<string, string>>;
  /** Replaces every secret value in the output as it is written (and in the command echoed at its top), also from a job that outlives the command. */
  readonly mask: Masker;
  readonly signal: AbortSignal;
  readonly now: () => number;
}

export type BashRun =
  | { readonly cancelled: true }
  | {
      readonly cancelled: false;
      readonly text: string;
      readonly exitCode: number;
      readonly killed: boolean;
      readonly seconds: number;
    };

const decoder = new TextDecoder('utf-8');

/** The bytes the result is built from: all of the file up to 4 MB, else its first 2 MB, a marker, and its last 2 MB. */
export function readOutput(path: string): string {
  const size = statSync(path).size;
  const fd = openSync(path, 'r');
  try {
    const read = (length: number, position: number): Buffer => {
      const buffer = Buffer.alloc(length);
      let got = 0;
      while (got < length) {
        const n = readSync(fd, buffer, got, length - got, position + got);
        if (n === 0) break;
        got += n;
      }
      return buffer.subarray(0, got);
    };
    if (size <= BIG_OUTPUT_LIMIT) return decoder.decode(read(size, 0));
    const head = read(BIG_OUTPUT_PART, 0);
    const tail = read(BIG_OUTPUT_PART, size - BIG_OUTPUT_PART);
    return decoder.decode(Buffer.concat([head, Buffer.from(bigOutputMarker(size, path)), tail]));
  } finally {
    closeSync(fd);
  }
}

export const killGroup = (pid: number): void => {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // the group is already gone
  }
};

/** How long the output pipes get to run dry after bash itself has exited, before the result is read. */
const DRAIN_MS = 250;

interface Lane {
  push(chunk: Buffer): void;
  /** Writes what the masker was holding back (a value could still have been split across the next chunk). */
  flush(): void;
  /** The stream is over: also the bytes of a character the last chunk cut. */
  end(): void;
}

/** One pipe's bytes, decoded and masked as they arrive (a value split across two chunks is caught), then appended to the file. */
function lane(write: (text: string) => void, mask: Masker): Lane {
  const decoder = new StringDecoder('utf8');
  const stream = mask.stream();
  return {
    push: chunk => write(stream.push(decoder.write(chunk))),
    flush: () => write(stream.flush()),
    end: () => {
      write(stream.push(decoder.end()));
      write(stream.flush());
    },
  };
}

/**
 * One command in a fresh `bash -c`, in its own process group, stdin closed. Not a login shell: a person's profile would put another
 * install's client first on the path, or name another home, after the launch set the ferret's own. The command's stdout and stderr come back
 * through pipes and are masked BEFORE they reach the output file, so a job the command left running (`nohup … &`) that
 * writes later is masked too; the file is only ever written by this function. The group is killed (SIGKILL) when the
 * timeout runs out or the signal aborts; a job the command left running is not touched when the command ends by itself.
 * A folder that does not exist is an error with a sentence, never created.
 */
export async function runBash(input: BashRunInput): Promise<BashRun> {
  if (!isDirectory(input.cwd)) throw new Error(`the working directory ${input.cwd} does not exist; no command was run`);
  const fd = openSync(input.outputPath, 'w');
  let open = true;
  const write = (text: string): void => {
    if (open && text !== '') writeSync(fd, text);
  };
  write(`$ ${input.mask.apply(input.command)}\n`);
  const started = input.now();
  // stderr joins stdout inside bash, so the two come back in the order they were written; what bash itself
  // says before that still arrives on the second pipe.
  const child = spawn(Bun.which('bash') ?? Bun.which('sh') ?? 'bash', ['-c', `exec 2>&1; ${input.command}`], {
    cwd: input.cwd,
    env: input.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  const lanes = [lane(write, input.mask), lane(write, input.mask)];
  child.stdout?.on('data', (chunk: Buffer) => lanes[0]?.push(chunk));
  child.stderr?.on('data', (chunk: Buffer) => lanes[1]?.push(chunk));
  // `close` is when every pipe has ended: a job that kept them open delays it past the command's own exit.
  const closed = new Promise<void>(resolve =>
    child.once('close', () => {
      for (const l of lanes) l.end();
      open = false;
      closeSync(fd);
      resolve();
    }),
  );
  const pid = child.pid;
  let killed = false;
  let cancelled = input.signal.aborted;
  const onAbort = (): void => {
    cancelled = true;
    if (pid !== undefined) killGroup(pid);
  };
  if (cancelled) onAbort();
  input.signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    killed = true;
    if (pid !== undefined) killGroup(pid);
  }, input.timeoutS * 1000);
  const exitCode = await new Promise<number>(resolve => {
    child.once('error', () => resolve(127));
    child.once('exit', (code, sig) => resolve(code ?? (sig ? 128 + (signalNumber(sig) ?? 9) : 1)));
  });
  clearTimeout(timer);
  input.signal.removeEventListener('abort', onAbort);
  let patience: ReturnType<typeof setTimeout> | undefined;
  const drained = await Promise.race([
    closed.then(() => true),
    new Promise<boolean>(resolve => {
      patience = setTimeout(() => resolve(false), DRAIN_MS);
    }),
  ]);
  clearTimeout(patience);
  for (const l of lanes) l.flush();
  // Nothing writes the file any more only when the pipes have ended; otherwise a left-over job is still appending (masked).
  if (drained) maskFile(input.outputPath, input.mask);
  if (cancelled) return { cancelled: true };
  const seconds = (input.now() - started) / 1000;
  return {
    cancelled: false,
    text: withoutCommandEcho(input.mask.apply(readOutput(input.outputPath)), input.mask.apply(input.command)),
    exitCode,
    killed,
    seconds,
  };
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function signalNumber(name: NodeJS.Signals): number | undefined {
  const table: Partial<Record<NodeJS.Signals, number>> = {
    SIGHUP: 1,
    SIGINT: 2,
    SIGQUIT: 3,
    SIGABRT: 6,
    SIGKILL: 9,
    SIGSEGV: 11,
    SIGPIPE: 13,
    SIGALRM: 14,
    SIGTERM: 15,
  };
  return table[name];
}
