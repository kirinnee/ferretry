// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/agent.py (tool_bash) — MIT, Copyright (c) Microsoft Corporation. Changes: TypeScript on node:child_process; no hooks.
import { spawn } from 'node:child_process';
import { closeSync, openSync, readSync, statSync, writeSync } from 'node:fs';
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
  /** Replaces every secret value in the output file (and the command echoed at its top) once the command has ended. */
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

/**
 * One command in a fresh `bash -lc`, in its own process group, stdin closed, output merged into one file. The group is
 * killed (SIGKILL) when the timeout runs out or the signal aborts; a job the command left running with `nohup … &` is
 * not touched when the command ends by itself. A folder that does not exist is an error with a sentence, never created.
 */
export async function runBash(input: BashRunInput): Promise<BashRun> {
  if (!isDirectory(input.cwd)) throw new Error(`the working directory ${input.cwd} does not exist; no command was run`);
  const fd = openSync(input.outputPath, 'w');
  try {
    writeSync(fd, `$ ${input.command}\n`);
    const started = input.now();
    const child = spawn(Bun.which('bash') ?? Bun.which('sh') ?? 'bash', ['-lc', input.command], {
      cwd: input.cwd,
      env: input.env,
      stdio: ['ignore', fd, fd],
      detached: true,
    });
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
    maskFile(input.outputPath, input.mask);
    if (cancelled) return { cancelled: true };
    const seconds = (input.now() - started) / 1000;
    return {
      cancelled: false,
      text: withoutCommandEcho(readOutput(input.outputPath), input.mask.apply(input.command)),
      exitCode,
      killed,
      seconds,
    };
  } finally {
    closeSync(fd);
  }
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
