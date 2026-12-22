import type { createAndroidDriver } from '../drivers/android/driver.ts';
import type { PhoneBackend, Result } from './backend.ts';
import type { ScreenRow } from './clean.ts';

type AndroidDriver = ReturnType<typeof createAndroidDriver>;

const lift = <T>(
  done: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly sentence: string },
): Result<T> => (done.ok ? { ok: true, value: done.value } : { ok: false, sentence: done.sentence });
const nothing = (done: { readonly ok: boolean; readonly sentence?: string }): Result<void> =>
  done.ok ? { ok: true, value: undefined } : { ok: false, sentence: done.sentence ?? 'That did not work.' };

/** uiautomator's `[left,top][right,bottom]`: two corners, in the screen's own pixels. Anything else is not a row. */
export function cornersOf(bounds: string): { x: number; y: number; width: number; height: number } | undefined {
  const found = /^\[(-?\d{1,6}),(-?\d{1,6})\]\[(-?\d{1,6}),(-?\d{1,6})\]$/.exec(bounds);
  if (found === null) return undefined;
  const [left, top, right, bottom] = found.slice(1).map(Number) as [number, number, number, number];
  return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

const TYPABLE = /^[\x20-\x7e]$/;
const PART_MAX = 200;

/**
 * Text cut into what `input text` can take, so one character that cannot be typed (anything but plain keyboard characters) fails alone
 * and does not take the text around it with it. A `%` followed by `s` would be typed as a space, so the two are never in one call: the
 * `%` ends one part and the `s` starts the next. Each part is at most the driver's own limit.
 */
function typingParts(text: string): readonly ({ kind: 'type'; text: string } | { kind: 'skip' })[] {
  const parts: ({ kind: 'type'; text: string } | { kind: 'skip' })[] = [];
  let run = '';
  const flush = (): void => {
    if (run !== '') parts.push({ kind: 'type', text: run });
    run = '';
  };
  for (const character of text) {
    if (!TYPABLE.test(character)) {
      flush();
      parts.push({ kind: 'skip' });
      continue;
    }
    if ((run.endsWith('%') && character === 's') || run.length >= PART_MAX) flush();
    run += character;
  }
  flush();
  return parts;
}

/** The Android driver as the phones lane's backend: running and ready phones only, the channel's own words for everything. */
export function androidBackend(driver: AndroidDriver): PhoneBackend {
  /** The size each phone said when it first became ready: a busy `adb` later does not make a known phone disappear. */
  const sizes = new Map<string, { transport: string | undefined; width: number; height: number }>();
  return {
    async list(signal) {
      const found = await driver.phones(signal);
      if (!found.ok) return lift(found);
      const ready = [];
      const running = found.value.filter(candidate => candidate.state === 'device');
      for (const serial of [...sizes.keys()])
        if (!running.some(candidate => candidate.serial === serial)) sizes.delete(serial);
      for (const phone of running) {
        let known = sizes.get(phone.serial);
        // Another phone under the same serial (another transport) is a new phone: its size is read again.
        if (known !== undefined && known.transport !== phone.transport) known = undefined;
        if (known === undefined) {
          const read = await driver.size(phone.serial, signal);
          // A NEW phone that cannot say how big its screen is is not ready (an emulator still booting): it is listed when it can.
          if (!read.ok) continue;
          known = { transport: phone.transport, ...read.value };
          sizes.set(phone.serial, known);
        }
        const named = phone.model?.replaceAll('_', ' ') ?? '';
        ready.push({
          id: phone.serial,
          kind: 'android' as const,
          name: named !== '' ? named : phone.emulator ? `Emulator ${phone.serial.slice(9)}` : phone.serial,
          width: known.width,
          height: known.height,
          ...(phone.transport === undefined ? {} : { generation: phone.transport }),
          ...(phone.emulator ? {} : { real: true }),
        });
      }
      return { ok: true, value: ready };
    },
    async open(id, signal) {
      return nothing(await driver.size(id, signal));
    },
    async resized() {},
    forget() {},
    async screenshot(id, signal) {
      return lift(await driver.screenshot(id, signal));
    },
    async tap(id, x, y, signal) {
      return nothing(await driver.tap(id, x, y, signal));
    },
    // A long press is a swipe that stays where it is: adb's `input swipe` with one point twice and a time.
    async longPress(id, x, y, ms, signal) {
      return nothing(await driver.swipe(id, [x, y], [x, y], ms, signal));
    },
    async swipe(id, from, to, ms, signal) {
      return nothing(await driver.swipe(id, from, to, ms, signal));
    },
    async type(id, text, signal) {
      // What can be typed together is typed together; a character that cannot be typed fails ALONE, never the text around it.
      let refused = 0;
      let failure: string | undefined;
      for (const part of typingParts(text)) {
        if (signal.aborted) return { ok: false, sentence: 'Typing was stopped.' };
        if (part.kind === 'skip') {
          refused += 1;
          continue;
        }
        const typed = await driver.type(id, part.text, signal);
        if (!typed.ok) failure ??= typed.sentence;
      }
      if (failure !== undefined) return { ok: false, sentence: failure };
      return refused === 0
        ? { ok: true, value: undefined }
        : { ok: false, sentence: 'Android can type plain keyboard characters only; the others were left out.' };
    },
    async key(id, key, signal) {
      return nothing(await driver.key(id, key, signal));
    },
    async tree(id, signal) {
      const read = await driver.tree(id, signal);
      if (!read.ok) return lift(read);
      const rows: ScreenRow[] = [];
      for (const node of read.value) {
        const box = cornersOf(node.bounds);
        if (box === undefined) continue;
        rows.push({
          role: node.kind,
          label: node.text !== '' ? node.text : node.description !== '' ? node.description : node.id,
          ...box,
          tappable: node.clickable,
        });
      }
      return { ok: true, value: rows };
    },
  };
}
