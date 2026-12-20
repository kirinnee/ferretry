import { z } from 'zod';
import type { RunResult } from '../android/driver.ts';
import { done, keyWord, pointWords, refuse, swipeWords, SWIPE_SECONDS, textWords, udidOf, type Done } from './input.ts';
import { readTree, TREE_MAX_BYTES, type TreeNode } from './tree.ts';

/**
 * THE APPLE DRIVER, on a Mac worker: a simulator's screen out, touch back, over `xcrun simctl` and `idb`. It shows and drives
 * simulators that ALREADY EXIST (booted or not): it never creates, erases, deletes or clones one, and installs nothing. An Apple
 * Watch simulator gets pictures and taps only: no swipe, no typing, no buttons.
 *
 * Every call returns the value or ONE sentence; nothing throws for a bad request, a missing tool, a timeout or a tool error. Every
 * command is an argv array run without a shell (`ports.run`), and every word in it is a simulator id the machine itself listed, a
 * checked integer, a name from a table, or typed text after `--`.
 */

export type { RunResult };
export type AppleFamily = 'ios' | 'ipados' | 'watchos';

const SCREENSHOT_MAX_BYTES = 16 * 1_048_576;
const LIST_MAX_BYTES = 1_048_576;
const SHORT_MS = 10_000;
const BOOT_MS = 120_000;

export interface ApplePorts {
  /** Runs one program with an argv array, no shell, a time limit and an output cap. Never rejects. */
  readonly run: (
    tool: 'xcrun' | 'idb',
    args: readonly string[],
    limits: { readonly timeoutMs: number; readonly maxBytes: number },
  ) => Promise<RunResult>;
}

export interface Simulator {
  readonly udid: string;
  readonly name: string;
  readonly family: AppleFamily;
  readonly booted: boolean;
}

export interface AppleCounts {
  /** Simulators this Mac has, by what they are; a family with none is absent. */
  readonly counts: Readonly<Partial<Record<AppleFamily, number>>>;
  /** Why there are none, when there is something to say. */
  readonly note?: string;
}

const List = z.object({
  devices: z.record(
    z.string(),
    z.array(z.object({ udid: z.string(), name: z.string(), state: z.string(), isAvailable: z.boolean().optional() })),
  ),
});

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const PNG = [0x89, 0x50, 0x4e, 0x47] as const;
const startsWith = (bytes: Uint8Array, magic: readonly number[]): boolean =>
  magic.every((byte, at) => bytes[at] === byte);
const safe = (value: string): string => value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 64);

/** The first useful line of a tool's complaint, made safe to show: no control characters, one sentence. */
function complaint(stderr: string, stdout: string): string {
  const line =
    `${stderr}\n${stdout}`
      .split('\n')
      .map(piece => piece.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim())
      .find(piece => piece !== '') ?? '';
  const clipped = line.length > 160 ? `${line.slice(0, 160)}…` : line;
  return clipped === '' ? '' : /[.!?…]$/.test(clipped) ? clipped : `${clipped}.`;
}

/** `com.apple.CoreSimulator.SimRuntime.iOS-17-5` → ios (or ipados for an iPad); watchOS → watchos; tvOS, visionOS: not ours. */
function familyOf(runtime: string, name: string): AppleFamily | undefined {
  if (/SimRuntime\.watchOS-/.test(runtime)) return 'watchos';
  if (/SimRuntime\.iOS-/.test(runtime)) return /^iPad/.test(name) ? 'ipados' : 'ios';
  return undefined;
}

export function createAppleDriver(ports: ApplePorts) {
  const call = async (
    tool: 'xcrun' | 'idb',
    args: readonly string[],
    what: string,
    limits: { readonly timeoutMs?: number; readonly maxBytes?: number } = {},
  ): Promise<Done<RunResult>> => {
    const result = await ports.run(tool, args, {
      timeoutMs: limits.timeoutMs ?? SHORT_MS,
      maxBytes: limits.maxBytes ?? 65_536,
    });
    if (result.missing === true) {
      return refuse(
        tool === 'xcrun'
          ? 'xcrun is not installed on this machine: simulators need a Mac with Xcode.'
          : 'idb is not installed on this machine, or is not on its PATH: install idb and idb_companion to tap or read the screen.',
      );
    }
    if (result.timedOut === true) return refuse(`${what} took too long, so it was stopped.`);
    if (result.code !== 0) {
      const why = complaint(result.stderr, text(result.stdout));
      return refuse(`${what} failed${why === '' ? '.' : `: ${why}`}`);
    }
    return done(result);
  };

  /** The simulators already defined here, from `xcrun simctl list devices available --json`. */
  async function simulators(): Promise<Done<readonly Simulator[]>> {
    const listed = await call('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], 'Listing simulators', {
      maxBytes: LIST_MAX_BYTES,
    });
    if (!listed.ok) return listed;
    if (listed.value.truncated === true) return refuse('The list of simulators is larger than this will read.');
    let json: unknown;
    try {
      json = JSON.parse(text(listed.value.stdout));
    } catch {
      return refuse('Listing simulators gave something that is not a list.');
    }
    const parsed = List.safeParse(json);
    if (!parsed.success) return refuse('Listing simulators gave a list this does not understand.');
    const found: Simulator[] = [];
    for (const [runtime, devices] of Object.entries(parsed.data.devices)) {
      for (const device of devices) {
        const family = familyOf(runtime, device.name);
        if (family === undefined || device.isAvailable === false || !udidOf(device.udid).ok) continue;
        found.push({ udid: device.udid, name: safe(device.name), family, booted: device.state === 'Booted' });
      }
    }
    return done(found);
  }

  /** The id is checked, then looked up in what this machine lists: a word that reaches simctl or idb is the machine's own. */
  const find = async (udid: string): Promise<Done<Simulator>> => {
    const checked = udidOf(udid);
    if (!checked.ok) return checked;
    const known = await simulators();
    if (!known.ok) return known;
    const sim = known.value.find(candidate => candidate.udid.toLowerCase() === checked.value.toLowerCase());
    return sim === undefined
      ? refuse('There is no simulator with that id on this machine, and this does not create one.')
      : done(sim);
  };

  const running = async (udid: string): Promise<Done<Simulator>> => {
    const sim = await find(udid);
    if (!sim.ok) return sim;
    return sim.value.booted ? sim : refuse(`The simulator "${sim.value.name}" is not booted.`);
  };

  async function boot(udid: string): Promise<Done<void>> {
    const sim = await find(udid);
    if (!sim.ok) return sim;
    if (sim.value.booted) return refuse(`The simulator "${sim.value.name}" is already booted.`);
    const booted = await call('xcrun', ['simctl', 'boot', sim.value.udid], `Booting "${sim.value.name}"`, {
      timeoutMs: BOOT_MS,
    });
    return booted.ok ? done(undefined) : booted;
  }

  async function shutdown(udid: string): Promise<Done<void>> {
    const sim = await running(udid);
    if (!sim.ok) return sim;
    const stopped = await call('xcrun', ['simctl', 'shutdown', sim.value.udid], `Shutting down "${sim.value.name}"`, {
      timeoutMs: BOOT_MS,
    });
    return stopped.ok ? done(undefined) : stopped;
  }

  async function screenshot(udid: string): Promise<Done<Uint8Array>> {
    const sim = await running(udid);
    if (!sim.ok) return sim;
    const taken = await call(
      'xcrun',
      ['simctl', 'io', sim.value.udid, 'screenshot', '--type=png', '-'],
      'Taking the screen picture',
      { timeoutMs: 15_000, maxBytes: SCREENSHOT_MAX_BYTES },
    );
    if (!taken.ok) return taken;
    if (taken.value.truncated === true) return refuse('The screen picture is larger than this link will carry.');
    return startsWith(taken.value.stdout, PNG)
      ? done(taken.value.stdout)
      : refuse('The simulator did not give a picture: its screen may be off.');
  }

  /** An `idb ui` command on a booted simulator; the Watch only gets what `watchOk` says. */
  const touch = async (
    udid: string,
    words: Done<readonly string[]>,
    verb: string,
    what: string,
    watchOk = false,
  ): Promise<Done<void>> => {
    if (!words.ok) return words;
    const sim = await running(udid);
    if (!sim.ok) return sim;
    if (sim.value.family === 'watchos' && !watchOk)
      return refuse('An Apple Watch simulator takes taps and pictures only.');
    const sent = await call('idb', ['ui', verb, '--udid', sim.value.udid, ...words.value], what);
    return sent.ok ? done(undefined) : sent;
  };

  return {
    simulators,
    boot,
    shutdown,
    screenshot,
    tap: (udid: string, x: number, y: number) => {
      const point = pointWords(x, y);
      return touch(udid, point, 'tap', 'The tap', true);
    },
    swipe: (
      udid: string,
      from: readonly [number, number],
      to: readonly [number, number],
      seconds: number = SWIPE_SECONDS.usual,
    ) => touch(udid, swipeWords(from, to, seconds), 'swipe', 'The swipe'),
    type: (udid: string, typed: string) => touch(udid, textWords(typed), 'text', 'Typing'),
    key: (udid: string, name: string) => {
      const word = keyWord(name);
      return touch(udid, word.ok ? done([word.value]) : word, 'button', 'The button press');
    },
    /** The screen's text tree: what an agent reads instead of a picture. Not for the Watch (pictures and taps only). */
    async tree(udid: string): Promise<Done<readonly TreeNode[]>> {
      const sim = await running(udid);
      if (!sim.ok) return sim;
      if (sim.value.family === 'watchos') return refuse('An Apple Watch simulator takes taps and pictures only.');
      const dumped = await call(
        'idb',
        ['ui', 'describe-all', '--udid', sim.value.udid, '--json'],
        "Reading the screen's text",
        {
          timeoutMs: 20_000,
          maxBytes: TREE_MAX_BYTES,
        },
      );
      if (!dumped.ok) return dumped;
      if (dumped.value.truncated === true) return refuse("The screen's text tree is larger than this will read.");
      return readTree(text(dumped.value.stdout));
    },
    /** `ios × N`, `ipados × N`, `watchos × N` for the hello: the simulators defined here. Nothing on a machine without Xcode. */
    async count(): Promise<AppleCounts> {
      const listed = await simulators();
      if (!listed.ok) return { counts: {}, note: listed.sentence };
      const counts: Partial<Record<AppleFamily, number>> = {};
      for (const sim of listed.value) counts[sim.family] = (counts[sim.family] ?? 0) + 1;
      return Object.keys(counts).length === 0
        ? { counts, note: 'Xcode lists no iOS, iPadOS or watchOS simulator on this machine.' }
        : { counts };
    },
  };
}
