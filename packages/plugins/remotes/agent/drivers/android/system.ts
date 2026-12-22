import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { done, refuse } from './input.ts';
import type { AndroidPorts } from './driver.ts';

/**
 * The real ports of the Android driver: run `adb` and `emulator` with an argv array and no shell. The Android SDK's own directory
 * (`ANDROID_HOME`, or the older `ANDROID_SDK_ROOT`) is where each lives when it is set; otherwise the command is looked up on PATH.
 */
export function androidSystem(env: Readonly<Record<string, string | undefined>>): AndroidPorts {
  const sdk = env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT;
  const program = (tool: 'adb' | 'emulator'): string =>
    sdk === undefined || sdk === '' ? tool : join(sdk, tool === 'adb' ? 'platform-tools' : 'emulator', tool);
  return {
    run: (tool, args, limits) =>
      new Promise(resolve => {
        execFile(
          program(tool),
          [...args],
          {
            encoding: 'buffer',
            timeout: limits.timeoutMs,
            maxBuffer: limits.maxBytes,
            windowsHide: true,
            // A killed call must really end: the worker counts it in flight until this callback runs.
            killSignal: 'SIGKILL',
            ...(limits.signal === undefined ? {} : { signal: limits.signal }),
          },
          (error, stdout, stderr) => {
            const failure = error as (NodeJS.ErrnoException & { killed?: boolean }) | null;
            const base = { stdout: new Uint8Array(stdout), stderr: stderr.toString('utf8').slice(0, 2_000) };
            if (failure === null) return resolve({ code: 0, ...base });
            if (failure.code === 'ABORT_ERR' || failure.name === 'AbortError')
              return resolve({ code: undefined, ...base, aborted: true });
            if (failure.code === 'ENOENT') return resolve({ code: undefined, ...base, missing: true });
            if (failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
              return resolve({ code: 0, ...base, truncated: true });
            if (failure.killed === true) return resolve({ code: undefined, ...base, timedOut: true });
            resolve({ code: typeof failure.code === 'number' ? failure.code : 1, ...base });
          },
        );
      }),
    launch: args =>
      new Promise(resolve => {
        const child = spawn(program('emulator'), [...args], { detached: true, stdio: 'ignore', windowsHide: true });
        child.once('error', () =>
          resolve(refuse('The Android emulator is not installed on this machine, or is not on its PATH.')),
        );
        child.once('spawn', () => {
          child.unref();
          resolve(done(undefined));
        });
      }),
    temporaryFile: async bytes => {
      const directory = await mkdtemp(join(tmpdir(), 'fyw-apk-'));
      const path = join(directory, 'app.apk');
      await writeFile(path, bytes, { mode: 0o600 });
      return { path, remove: () => rm(directory, { recursive: true, force: true }) };
    },
  };
}
