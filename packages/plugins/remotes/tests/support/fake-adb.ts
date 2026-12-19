import type { AndroidPorts, RunResult } from '../../agent/drivers/android/driver.ts';

export interface Call {
  readonly tool: 'adb' | 'emulator';
  readonly args: readonly string[];
}

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
export const ok = (stdout: string | Uint8Array = '', stderr = ''): RunResult => ({
  code: 0,
  stdout: typeof stdout === 'string' ? encode(stdout) : stdout,
  stderr,
});
export const failed = (stderr: string, code = 1): RunResult => ({ code, stdout: new Uint8Array(), stderr });
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/** A fake adb and emulator: every call is recorded as an argv array, and `answer` says what each one returns. */
export function fakeAndroid(answer: (call: Call) => RunResult = () => ok()) {
  const calls: Call[] = [];
  const launched: (readonly string[])[] = [];
  const files: { path: string; bytes: Uint8Array; removed: boolean }[] = [];
  const ports: AndroidPorts = {
    run: async (tool, args) => {
      const call = { tool, args };
      calls.push(call);
      return answer(call);
    },
    launch: async args => {
      launched.push(args);
      return { ok: true, value: undefined };
    },
    temporaryFile: async bytes => {
      const file = { path: '/tmp/fyw-apk-test/app.apk', bytes, removed: false };
      files.push(file);
      return {
        path: file.path,
        remove: async () => {
          file.removed = true;
        },
      };
    },
  };
  return { ports, calls, launched, files };
}
