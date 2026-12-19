import type { ApplePorts, RunResult } from '../../agent/drivers/apple/driver.ts';

export interface AppleCall {
  readonly tool: 'xcrun' | 'idb';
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

export const PHONE = '11111111-AAAA-BBBB-CCCC-111111111111';
export const PAD = '22222222-AAAA-BBBB-CCCC-222222222222';
export const WATCH = '33333333-AAAA-BBBB-CCCC-333333333333';
export const OFF = '44444444-AAAA-BBBB-CCCC-444444444444';

/** `simctl list devices available --json` of a Mac with a booted iPhone, a booted iPad, a booted Watch, a shut-down iPhone, a TV. */
const SIMCTL_LIST = JSON.stringify({
  devices: {
    'com.apple.CoreSimulator.SimRuntime.iOS-17-5': [
      { udid: PHONE, name: 'iPhone 15', state: 'Booted', isAvailable: true },
      { udid: OFF, name: 'iPhone SE', state: 'Shutdown', isAvailable: true },
      { udid: PAD, name: 'iPad Pro (11-inch)', state: 'Booted', isAvailable: true },
      { udid: '55555555-AAAA-BBBB-CCCC-555555555555', name: 'iPhone 8', state: 'Shutdown', isAvailable: false },
    ],
    'com.apple.CoreSimulator.SimRuntime.watchOS-10-5': [
      { udid: WATCH, name: 'Apple Watch Series 9', state: 'Booted', isAvailable: true },
    ],
    'com.apple.CoreSimulator.SimRuntime.tvOS-17-5': [
      { udid: '66666666-AAAA-BBBB-CCCC-666666666666', name: 'Apple TV', state: 'Booted', isAvailable: true },
    ],
  },
});

/** A fake xcrun and idb: every call is recorded as an argv array, and `answer` says what each one returns. */
export function fakeApple(answer: (call: AppleCall) => RunResult = () => ok()) {
  const calls: AppleCall[] = [];
  const ports: ApplePorts = {
    run: async (tool, args) => {
      const call = { tool, args };
      calls.push(call);
      return answer(call);
    },
  };
  return { ports, calls };
}

/** A Mac: the list above answers `simctl list`, everything else is `fallback`. */
export const mac =
  (fallback: (call: AppleCall) => RunResult = () => ok()) =>
  (call: AppleCall): RunResult =>
    call.tool === 'xcrun' && call.args[1] === 'list' ? ok(SIMCTL_LIST) : fallback(call);
