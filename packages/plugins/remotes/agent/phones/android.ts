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

/** The Android driver as the phones lane's backend: running and ready phones only, the channel's own words for everything. */
export function androidBackend(driver: AndroidDriver): PhoneBackend {
  return {
    async list() {
      const found = await driver.phones();
      if (!found.ok) return lift(found);
      const ready = [];
      for (const phone of found.value.filter(candidate => candidate.state === 'device')) {
        const size = await driver.size(phone.serial);
        // A phone that cannot say how big its screen is is not ready (an emulator still booting): it is listed when it can.
        if (!size.ok) continue;
        const named = phone.model?.replaceAll('_', ' ') ?? '';
        ready.push({
          id: phone.serial,
          kind: 'android' as const,
          name: named !== '' ? named : phone.emulator ? `Emulator ${phone.serial.slice(9)}` : phone.serial,
          width: size.value.width,
          height: size.value.height,
        });
      }
      return { ok: true, value: ready };
    },
    async open(id) {
      return nothing(await driver.size(id));
    },
    async resized() {},
    forget() {},
    async screenshot(id) {
      return lift(await driver.screenshot(id));
    },
    async tap(id, x, y) {
      return nothing(await driver.tap(id, x, y));
    },
    // A long press is a swipe that stays where it is: adb's `input swipe` with one point twice and a time.
    async longPress(id, x, y, ms) {
      return nothing(await driver.swipe(id, [x, y], [x, y], ms));
    },
    async swipe(id, from, to, ms) {
      return nothing(await driver.swipe(id, from, to, ms));
    },
    async type(id, text) {
      return nothing(await driver.type(id, text));
    },
    async key(id, key) {
      return nothing(await driver.key(id, key));
    },
    async tree(id) {
      const read = await driver.tree(id);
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
