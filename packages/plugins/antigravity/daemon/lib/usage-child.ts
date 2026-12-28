import { milliseconds } from '@ferretry/std';
import type { KernelPorts } from '@ferretry/kernel/contract';

/** agy's usage answer is a few hundred bytes; anything past this is not it. */
const MAX_BYTES = 256 * 1024;
/** How long agy may take: its own answer comes in about a second. */
const TIMEOUT_MS = 15_000;

/**
 * One run of `agy usage --json` with the machine's own sign-in home: the program's output as text, or nothing when it did not finish in
 * time, failed, or printed more than it should. The environment is the host's sealed one plus the two names below, so no other account's
 * credentials in the daemon's environment reach agy. stderr is read and dropped (an unread pipe would block it).
 */
export function runAgyUsage(kernel: Pick<KernelPorts, 'spawn' | 'clock'>, home: string) {
  return async (binary: string): Promise<string | undefined> => {
    const child = kernel.spawn.start(binary, ['usage', '--json'], {
      env: { HOME: home, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
      sealed: true,
      ownGroup: true,
    });
    const cancel = kernel.clock.after(milliseconds(TIMEOUT_MS), () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // already gone
      }
    });
    const decoder = new TextDecoder();
    let text = '';
    let bytes = 0;
    let tooBig = false;
    const out = (async () => {
      try {
        for await (const chunk of child.stdout) {
          bytes += chunk.byteLength;
          if (bytes > MAX_BYTES) {
            tooBig = true;
            child.kill('SIGTERM');
            return;
          }
          text += decoder.decode(chunk, { stream: true });
        }
      } catch {
        // the stream ended abruptly: the exit code says so
      }
    })();
    void (async () => {
      try {
        for await (const _ of child.stderr) void _;
      } catch {
        // as above
      }
    })();
    const code = await child.exited;
    await out;
    cancel();
    return code === 0 && !tooBig ? text : undefined;
  };
}
