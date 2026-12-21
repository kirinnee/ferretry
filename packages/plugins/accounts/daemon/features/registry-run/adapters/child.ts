import type { ChildHandle } from '@ferretry/kernel/contract';
import type { ChildOutcome } from '../lib/service.ts';

/** The most of each stream kept; the rest is drained and dropped. */
const CAP = 1_048_576;

async function drain(stream: ReadableStream<Uint8Array>): Promise<{ text: string; truncated: boolean }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size >= CAP) {
      truncated = true;
      continue;
    }
    const kept = value.slice(0, CAP - size);
    truncated ||= kept.length < value.length;
    chunks.push(kept);
    size += kept.length;
  }
  return { text: new TextDecoder().decode(Buffer.concat(chunks)), truncated };
}

/**
 * Reads a started child to its end: its pid is told first (so a nonce binds before the program can ask for anything),
 * then both streams are read up to a cap. A child ended by a signal (its timeout) has no code and says `timeout`.
 * `start` throwing is `spawn_failed` and carries no text of the error.
 */
export async function collect(start: () => ChildHandle, started: (pid: number) => void): Promise<ChildOutcome> {
  let child: ChildHandle;
  try {
    child = start();
  } catch {
    return { outcome: 'spawn_failed', stdout: '', stderr: '', truncated: false };
  }
  started(child.pid);
  const [out, err, code] = await Promise.all([drain(child.stdout), drain(child.stderr), child.exited]);
  return {
    outcome: code === null ? 'timeout' : 'exited',
    ...(code === null ? {} : { exitCode: code }),
    stdout: out.text,
    stderr: err.text,
    truncated: out.truncated || err.truncated,
  };
}
