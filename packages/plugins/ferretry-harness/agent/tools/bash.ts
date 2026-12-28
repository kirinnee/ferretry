// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/tool/shell.ts — MIT,
// Copyright (c) 2025 opencode. Changes: Effect, tree-sitter permission scanning, PowerShell/cmd and plugin env hooks
// removed (the host decides permissions); `workdir` goes through the WRITE fence; the child gets a credential-stripped
// environment; a non-zero exit is named in the metadata block; spill capped at 100 MiB; stderr is merged into stdout by
// the shell itself (see MERGE_STDERR), so the output is in the order the command wrote it. The command text itself is NOT
// sandboxed — the ferret's own limits and the Warden are what bound it.
import { type ChildProcess, spawn } from 'node:child_process';
import { type WriteStream, createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';
import { OWN_SCRATCH } from '../../contract/index.ts';
import { renderBashDescription } from './bash-description';
import { type Tool, defineTool } from './define';
import type { Fence } from './fence';
import { type Masker, isDroppedFromShell } from './mask';
import { MAX_BYTES, MAX_LINES, type Spill } from './truncate';
import type { StrictToolContext } from './types';

const DEFAULT_TIMEOUT_MS = 2 * 60 * 1000;
const SPILL_CAP_BYTES = 100 * 1024 * 1024;
const KILL_GRACE_MS = 3000;
const DRAIN_MS = 250;
/**
 * Put stderr on stdout's pipe before the command runs, on the same line so a shell's "line N" still counts from 1. Two
 * pipes read by two listeners have no order of their own — and each stream's masker holds back a tail, so a line from one
 * could land inside, or ahead of, a line from the other (stderr closing first handed its tail over first). One pipe
 * is the order the command wrote its output in, which is what "merged output" has to mean.
 */
const MERGE_STDERR = 'exec 2>&1; ';

const schema = z.object({
  command: z.string().describe('The command to execute'),
  timeout: z.number().int().positive().optional().describe('Optional timeout in milliseconds'),
  workdir: z
    .string()
    .optional()
    .describe(
      "The working directory to run the command in. Defaults to the current directory. Use this instead of 'cd' commands.",
    ),
});

/**
 * The environment bash gets: the one the host named, else the process's — minus the named secrets AND anything that
 * looks like a credential (the session's own FY_SESSION_TOKEN stays, and is masked in output), so a mode that forgets a name is still covered.
 */
export function bashEnvironment(ctx: Pick<StrictToolContext, 'shellEnv' | 'secretEnvNames'>): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(ctx.shellEnv ?? process.env)) {
    if (value === undefined || isDroppedFromShell(name, ctx)) continue;
    out[name] = value;
  }
  return out;
}

function tail(text: string, maxLines: number, maxBytes: number): { readonly text: string; readonly cut: boolean } {
  const lines = text.split('\n');
  if (lines.length <= maxLines && Buffer.byteLength(text, 'utf-8') <= maxBytes) return { text, cut: false };
  const out: string[] = [];
  let bytes = 0;
  for (let i = lines.length - 1; i >= 0 && out.length < maxLines; i--) {
    const current = lines[i] as string;
    const size = Buffer.byteLength(current, 'utf-8') + (out.length > 0 ? 1 : 0);
    if (bytes + size > maxBytes) {
      if (out.length === 0) {
        const buf = Buffer.from(current, 'utf-8');
        let start = Math.max(0, buf.length - maxBytes);
        while (start < buf.length && ((buf[start] as number) & 0xc0) === 0x80) start++;
        out.unshift(buf.subarray(start).toString('utf-8'));
      }
      break;
    }
    out.unshift(current);
    bytes += size;
  }
  return { text: out.join('\n'), cut: true };
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  }
}

interface RunInput {
  readonly shell: string;
  readonly command: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeout: number;
  readonly signal: AbortSignal;
  readonly mask: Masker;
}

async function run(input: RunInput, spill: Spill): Promise<string> {
  const keep = MAX_BYTES * 2;
  const list: Array<{ text: string; size: number }> = [];
  let used = 0;
  let full = '';
  let file = '';
  let sink: WriteStream | undefined;
  let written = 0;
  let cut = false;
  let expired = false;
  let aborted = false;
  let capNoted = false;
  let paused = false;

  const child = spawn(input.shell, ['-c', MERGE_STDERR + input.command], {
    cwd: input.cwd,
    env: input.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });

  const spawnFailure = new Promise<never>((_, reject) => child.once('error', reject));

  // the spill file is written no faster than the disk takes it: while its buffer is full the pipes are paused
  const put = (text: string): void => {
    const out = sink;
    if (!out || out.write(text) || paused) return;
    paused = true;
    child.stdout.pause();
    child.stderr.pause();
    out.once('drain', () => {
      paused = false;
      child.stdout.resume();
      child.stderr.resume();
    });
  };

  const onChunk = (chunk: string): void => {
    const size = Buffer.byteLength(chunk, 'utf-8');
    list.push({ text: chunk, size });
    used += size;
    while (used > keep && list.length > 1) {
      const item = list.shift();
      if (!item) break;
      used -= item.size;
      cut = true;
    }
    if (file) {
      if (written + size <= SPILL_CAP_BYTES) {
        put(chunk);
        written += size;
      } else if (!capNoted) {
        capNoted = true;
        put('\n[output file capped at 100 MiB]\n');
      }
    } else {
      full += chunk;
      if (Buffer.byteLength(full, 'utf-8') > MAX_BYTES) {
        file = spill.reserve();
        sink = createWriteStream(file, { mode: 0o600 });
        put(full);
        written = Buffer.byteLength(full, 'utf-8');
        full = '';
        cut = true;
      }
    }
  };

  const streamsDone = [child.stdout, child.stderr].map(stream => {
    const decoder = new StringDecoder('utf8');
    const masked = input.mask.stream();
    const emit = (text: string): void => {
      if (text) onChunk(text);
    };
    stream.on('data', (buf: Buffer) => emit(masked.push(decoder.write(buf))));
    return new Promise<void>(resolve => {
      stream.once('close', () => {
        emit(masked.push(decoder.end()));
        emit(masked.flush());
        resolve();
      });
    });
  });

  const onAbort = (): void => {
    aborted = true;
    killGroup(child, 'SIGTERM');
    setTimeout(() => killGroup(child, 'SIGKILL'), KILL_GRACE_MS).unref();
  };
  if (input.signal.aborted) onAbort();
  else input.signal.addEventListener('abort', onAbort, { once: true });

  const timer = setTimeout(() => {
    expired = true;
    killGroup(child, 'SIGTERM');
    setTimeout(() => killGroup(child, 'SIGKILL'), KILL_GRACE_MS).unref();
  }, input.timeout + 100);

  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve =>
    child.once('exit', (code, sig) => resolve({ code, signal: sig })),
  );

  let result: { code: number | null; signal: NodeJS.Signals | null };
  try {
    result = await Promise.race([exit, spawnFailure]);
    // give the pipes a moment to drain, then let go of any background process that still holds them
    await Promise.race([Promise.all(streamsDone), new Promise(resolve => setTimeout(resolve, DRAIN_MS))]);
  } finally {
    clearTimeout(timer);
    input.signal.removeEventListener('abort', onAbort);
    child.stdout.destroy();
    child.stderr.destroy();
  }
  // a destroyed pipe still closes: wait for it so the masker's held-back tail is flushed into the output
  await Promise.all(streamsDone);
  if (sink) {
    const stream = sink;
    await new Promise<void>(resolve => stream.end(() => resolve()));
  }

  const meta: string[] = [];
  if (expired) {
    meta.push(
      `shell tool terminated command after exceeding timeout ${input.timeout} ms. If this command is expected to take longer and is not waiting for interactive input, retry with a larger timeout value in milliseconds.`,
    );
  }
  if (aborted) meta.push('User aborted the command');
  if (!expired && !aborted) {
    if (result.code !== null && result.code !== 0) meta.push(`exit code: ${result.code}`);
    if (result.code === null && result.signal) meta.push(`terminated by signal ${result.signal}`);
  }

  const raw = list.map(item => item.text).join('');
  const end = tail(raw, MAX_LINES, MAX_BYTES);
  if (end.cut) cut = true;
  if (!file && end.cut) file = await spill.write(raw);

  let output = end.text;
  if (!output) output = '(no output)';
  if (cut && file) output = `...output truncated...\n\nFull output saved to: ${file}\n\n${output}`;
  if (meta.length > 0) output += `\n\n<shell_metadata>\n${meta.join('\n')}\n</shell_metadata>`;
  return output;
}

export function bashTool(ctx: StrictToolContext, fence: Fence, spill: Spill, mask: Masker): Tool {
  const tmp = ctx.shellEnv?.TMPDIR ?? join(ctx.home, OWN_SCRATCH);
  const shell = Bun.which('bash') ?? '/bin/sh';
  return defineTool(
    {
      name: 'bash',
      kind: 'execute',
      description: renderBashDescription({
        platform: process.platform,
        tmp,
        limits: { maxLines: MAX_LINES, maxBytes: MAX_BYTES },
        defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
      }),
      schema,
      bounds: 'self',
      async run(params, signal) {
        // a bash call may write anywhere its folder allows, so the folder is fenced like a write
        const cwd = params.workdir
          ? (await fence.resolveWrite(params.workdir)).real
          : (await fence.resolveWrite(fence.cwd)).real;
        // A folder that cannot be made is no reason to run nothing.
        await mkdir(ctx.shellEnv?.TMPDIR ?? tmp, { recursive: true }).catch(() => undefined);
        return run(
          {
            shell,
            command: params.command,
            cwd,
            env: bashEnvironment(ctx),
            timeout: params.timeout ?? DEFAULT_TIMEOUT_MS,
            signal,
            mask,
          },
          spill,
        );
      },
    },
    spill,
  );
}
