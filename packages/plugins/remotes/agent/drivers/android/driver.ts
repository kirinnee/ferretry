import { DRIVER_PICTURE_MAX_BYTES } from '../../../contract/index.ts';
import {
  avdNameOf,
  done,
  isEmulatorSerial,
  keyWord,
  pointWords,
  refuse,
  serialOf,
  swipeWords,
  SWIPE_MS,
  textWord,
  type Done,
} from './input.ts';
import { readTree, TREE_MAX_BYTES, type TreeNode } from './tree.ts';

/**
 * THE ANDROID DRIVER, on the worker: a phone's screen out, touch and keys back, over `adb`. It shows and drives phones that EXIST:
 * the emulators (AVDs) already defined on this machine and USB phones that are plugged in. It never creates or deletes an AVD,
 * never pairs or reboots a phone, and installs an app only into an emulator.
 *
 * Every call returns the value or ONE sentence; nothing throws for a bad request, a missing tool, a timeout or an adb error.
 * Every command is an argv array run without a shell (`ports.run`), and every word in it is a checked name, a checked integer, a
 * serial adb itself listed the shape of, or text quoted for the phone's own shell (`input.ts`).
 */

const SCREENSHOT_MAX_BYTES = DRIVER_PICTURE_MAX_BYTES;
export const APK_MAX_BYTES = 200 * 1_048_576;
const SHORT_MS = 10_000;
const INSTALL_MS = 120_000;
/** The text tree is given up on before the daemon gives up on its own wait (10 s): a try that outlives the daemon's wait would make the next try hear "already being read". */
const TREE_MS = 9_000;

export interface RunResult {
  /** The exit status; `undefined` when the program could not run (`missing`) or was stopped (`timedOut`). */
  readonly code: number | undefined;
  readonly stdout: Uint8Array;
  readonly stderr: string;
  readonly missing?: boolean;
  readonly timedOut?: boolean;
  /** The caller's signal fired and the program was killed. */
  readonly aborted?: boolean;
  /** More output than the cap: what is here is the start of it. */
  readonly truncated?: boolean;
}

export interface AndroidPorts {
  /** Runs one program with an argv array, no shell, a time limit and an output cap. Never rejects. */
  readonly run: (
    tool: 'adb' | 'emulator',
    args: readonly string[],
    limits: { readonly timeoutMs: number; readonly maxBytes: number; readonly signal?: AbortSignal },
  ) => Promise<RunResult>;
  /** Starts an emulator that keeps running after this call (detached, no output kept). */
  readonly launch: (args: readonly string[]) => Promise<Done<void>>;
  /** Writes an app to a private temporary file whose name this machine chose, and removes it again. */
  readonly temporaryFile: (
    bytes: Uint8Array,
  ) => Promise<{ readonly path: string; readonly remove: () => Promise<void> }>;
}

export interface Phone {
  readonly serial: string;
  /** `device` is ready; anything else (`offline`, `unauthorized`) is adb's word for why it is not. */
  readonly state: string;
  readonly emulator: boolean;
  /** adb's own `model:` word for it (`Pixel_8`), when it said one. */
  readonly model?: string;
  /** adb's `transport_id:`: another phone that comes to hold the same serial has another one. */
  readonly transport?: string;
}

export interface Avd {
  readonly name: string;
  /** Running now: the serial it answers on. */
  readonly serial?: string;
}

export interface AndroidCount {
  /** Phones this machine can show: every AVD defined here, plus every USB phone adb sees. */
  readonly count: number;
  /** Why it is 0 or low, when there is something to say. */
  readonly note?: string;
}

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const PNG = [0x89, 0x50, 0x4e, 0x47] as const;
const ZIP = [0x50, 0x4b, 0x03, 0x04] as const;
const startsWith = (bytes: Uint8Array, magic: readonly number[]): boolean =>
  magic.every((byte, at) => bytes[at] === byte);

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

export function createAndroidDriver(ports: AndroidPorts) {
  const call = async (
    tool: 'adb' | 'emulator',
    args: readonly string[],
    what: string,
    limits: { readonly timeoutMs?: number; readonly maxBytes?: number; readonly signal?: AbortSignal } = {},
  ): Promise<Done<RunResult>> => {
    const result = await ports.run(tool, args, {
      timeoutMs: limits.timeoutMs ?? SHORT_MS,
      maxBytes: limits.maxBytes ?? 65_536,
      ...(limits.signal === undefined ? {} : { signal: limits.signal }),
    });
    if (result.aborted === true) return refuse(`${what} was stopped.`);
    if (result.missing === true) {
      return refuse(
        tool === 'adb'
          ? 'adb is not installed on this machine, or is not on its PATH: install the Android platform-tools.'
          : 'The Android emulator is not installed on this machine, or is not on its PATH.',
      );
    }
    if (result.timedOut === true) return refuse(`${what} took too long, so it was stopped.`);
    if (result.code !== 0) {
      const why = complaint(result.stderr, text(result.stdout));
      return refuse(`${what} failed${why === '' ? '.' : `: ${why}`}`);
    }
    return done(result);
  };

  const onPhone = async (
    serial: string,
    args: readonly string[],
    what: string,
    limits?: { timeoutMs?: number; maxBytes?: number; signal?: AbortSignal },
  ) => {
    const checked = serialOf(serial);
    if (!checked.ok) return checked;
    return await call('adb', ['-s', checked.value, ...args], what, limits);
  };

  /** `adb devices -l`: a header line, then one line per phone, serial first and state second. */
  async function phones(signal?: AbortSignal): Promise<Done<readonly Phone[]>> {
    const listed = await call('adb', ['devices', '-l'], 'Listing phones', signal === undefined ? {} : { signal });
    if (!listed.ok) return listed;
    const found: Phone[] = [];
    for (const line of text(listed.value.stdout).split('\n')) {
      if (line.startsWith('List of devices')) continue;
      const [serial, state, ...words] = line.trim().split(/\s+/);
      if (serial === undefined || state === undefined || !serialOf(serial).ok) continue;
      const model = words.find(word => word.startsWith('model:'))?.slice(6);
      const transport = words.find(word => word.startsWith('transport_id:'))?.slice(13);
      found.push({
        serial,
        state,
        emulator: isEmulatorSerial(serial),
        ...(model === undefined || model === '' ? {} : { model }),
        ...(transport === undefined || !/^\d{1,10}$/.test(transport) ? {} : { transport }),
      });
    }
    return done(found);
  }

  /** The AVDs already defined here, each with the serial it answers on when it is running. Creating one is not a thing this does. */
  async function avds(): Promise<Done<readonly Avd[]>> {
    const listed = await call('emulator', ['-list-avds'], 'Listing emulators');
    if (!listed.ok) return listed;
    const names = text(listed.value.stdout)
      .split('\n')
      .map(line => line.trim())
      .filter(line => avdNameOf(line).ok);
    const running = await phones();
    const serialByName = new Map<string, string>();
    if (running.ok) {
      for (const phone of running.value.filter(candidate => candidate.emulator && candidate.state === 'device')) {
        const named = await onPhone(phone.serial, ['emu', 'avd', 'name'], 'Reading an emulator name');
        const name = named.ok ? text(named.value.stdout).split('\n')[0]?.trim() : undefined;
        if (name !== undefined) serialByName.set(name, phone.serial);
      }
    }
    return done(names.map(name => ({ name, ...(serialByName.has(name) ? { serial: serialByName.get(name) } : {}) })));
  }

  /** The screen's size in pixels now (`wm size`: an override wins over the physical size), or one sentence. */
  async function size(
    serial: string,
    signal?: AbortSignal,
  ): Promise<Done<{ readonly width: number; readonly height: number }>> {
    const asked = await onPhone(
      serial,
      ['shell', 'wm', 'size'],
      'Reading the screen size',
      signal === undefined ? {} : { signal },
    );
    if (!asked.ok) return asked;
    const lines = text(asked.value.stdout).split('\n');
    const read = (word: string) =>
      lines
        .map(line => new RegExp(`^\\s*${word} size:\\s*(\\d{1,5})x(\\d{1,5})\\s*$`).exec(line))
        .find(found => found !== null);
    const found = read('Override') ?? read('Physical');
    const width = Number(found?.[1]);
    const height = Number(found?.[2]);
    return width >= 1 && height >= 1 ? done({ width, height }) : refuse('The phone did not say how big its screen is.');
  }

  async function startAvd(name: string): Promise<Done<void>> {
    const checked = avdNameOf(name);
    if (!checked.ok) return checked;
    const known = await avds();
    if (!known.ok) return known;
    const avd = known.value.find(candidate => candidate.name === checked.value);
    if (avd === undefined)
      return refuse(`There is no emulator named "${checked.value}" on this machine, and this does not create one.`);
    if (avd.serial !== undefined) return refuse(`The emulator "${avd.name}" is already running.`);
    return await ports.launch(['-avd', avd.name, '-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot-save']);
  }

  async function stopAvd(name: string): Promise<Done<void>> {
    const checked = avdNameOf(name);
    if (!checked.ok) return checked;
    const known = await avds();
    if (!known.ok) return known;
    const avd = known.value.find(candidate => candidate.name === checked.value);
    if (avd === undefined) return refuse(`There is no emulator named "${checked.value}" on this machine.`);
    if (avd.serial === undefined) return refuse(`The emulator "${avd.name}" is not running.`);
    const stopped = await onPhone(avd.serial, ['emu', 'kill'], `Stopping "${avd.name}"`);
    return stopped.ok ? done(undefined) : stopped;
  }

  async function screenshot(serial: string, signal?: AbortSignal): Promise<Done<Uint8Array>> {
    const taken = await onPhone(serial, ['exec-out', 'screencap', '-p'], 'Taking the screen picture', {
      timeoutMs: 15_000,
      maxBytes: SCREENSHOT_MAX_BYTES,
      ...(signal === undefined ? {} : { signal }),
    });
    if (!taken.ok) return taken;
    if (taken.value.truncated === true) return refuse('The screen picture is larger than this link will carry.');
    return startsWith(taken.value.stdout, PNG)
      ? done(taken.value.stdout)
      : refuse('The phone did not give a picture: the screen may be off or locked.');
  }

  const input = async (
    serial: string,
    words: Done<readonly string[]>,
    what: string,
    signal?: AbortSignal,
  ): Promise<Done<void>> => {
    if (!words.ok) return words;
    const sent = await onPhone(
      serial,
      ['shell', 'input', ...words.value],
      what,
      signal === undefined ? {} : { signal },
    );
    return sent.ok ? done(undefined) : sent;
  };

  return {
    phones,
    size,
    avds,
    startAvd,
    stopAvd,
    screenshot,
    tap: (serial: string, x: number, y: number, signal?: AbortSignal) => {
      const point = pointWords(x, y);
      return input(serial, point.ok ? done(['tap', ...point.value]) : point, 'The tap', signal);
    },
    swipe: (
      serial: string,
      from: readonly [number, number],
      to: readonly [number, number],
      ms: number = SWIPE_MS.usual,
      signal?: AbortSignal,
    ) => {
      const words = swipeWords(from, to, ms);
      return input(serial, words.ok ? done(['swipe', ...words.value]) : words, 'The swipe', signal);
    },
    type: (serial: string, typed: string, signal?: AbortSignal) => {
      const word = textWord(typed);
      return input(serial, word.ok ? done(['text', word.value]) : word, 'Typing', signal);
    },
    key: (serial: string, name: string, signal?: AbortSignal) => {
      const word = keyWord(name);
      return input(serial, word.ok ? done(['keyevent', word.value]) : word, 'The key press', signal);
    },
    /** The screen's text tree: what an agent reads instead of a picture. */
    async tree(serial: string, signal?: AbortSignal): Promise<Done<readonly TreeNode[]>> {
      const dumped = await onPhone(
        serial,
        ['exec-out', 'uiautomator', 'dump', '/dev/tty'],
        "Reading the screen's text",
        {
          timeoutMs: TREE_MS,
          maxBytes: TREE_MAX_BYTES,
          ...(signal === undefined ? {} : { signal }),
        },
      );
      return dumped.ok ? readTree(text(dumped.value.stdout)) : dumped;
    },
    /** Installs an app the daemon sent: into an EMULATOR only, never a USB phone, size-capped, from a file this machine made. */
    async install(serial: string, apk: Uint8Array): Promise<Done<void>> {
      const checked = serialOf(serial);
      if (!checked.ok) return checked;
      if (!isEmulatorSerial(checked.value))
        return refuse('Apps are installed into emulators only, never into a real phone.');
      if (apk.byteLength > APK_MAX_BYTES)
        return refuse(`That app is larger than the ${String(APK_MAX_BYTES / 1_048_576)} MB this will install.`);
      if (!startsWith(apk, ZIP)) return refuse('That is not an Android app file.');
      const file = await ports.temporaryFile(apk);
      try {
        const installed = await call('adb', ['-s', checked.value, 'install', '-r', file.path], 'The install', {
          timeoutMs: INSTALL_MS,
        });
        return installed.ok ? done(undefined) : installed;
      } finally {
        await file.remove().catch(() => undefined);
      }
    },
    /** `android × N` for the hello: the AVDs defined here plus the USB phones attached. */
    async count(): Promise<AndroidCount> {
      const defined = await avds();
      const attached = await phones();
      if (!defined.ok && !attached.ok) return { count: 0, note: attached.sentence };
      const usb = attached.ok ? attached.value.filter(phone => !phone.emulator && phone.state === 'device').length : 0;
      const count = (defined.ok ? defined.value.length : 0) + usb;
      return count === 0 ? { count, note: 'adb sees no emulator defined here and no phone plugged in.' } : { count };
    },
  };
}
