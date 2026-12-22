import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { device } from '@ferretry/kernel/testing';
import { PICTURE_CHUNK_HEADER_BYTES, PhonesAnswerSchema, TreeAnswerSchema } from '../../contract/index.ts';
import { WORKER, workerOnRealLink } from '../support/worker-lane.ts';

/**
 * A REAL EMULATOR (and real `adb`), THE REAL WORKER LANE, THE REAL LINK, THE REAL DAEMON SIDE. It runs only where an emulator is
 * already running and the runner says so (`FY_REAL_EMULATOR=1`, set by the proof workflow on the `proof/worker-phones` branch,
 * which is not part of any pull request): everywhere else it is skipped, and the integration test beside it is what runs.
 * An EMPTY emulator: no account is signed in. The pictures it sees are saved to `FY_PROOF_DIR` for the run's artifacts.
 */

const REAL = process.env.FY_REAL_EMULATOR === '1';
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? '';
const proof = process.env.FY_PROOF_DIR ?? join(tmpdir(), 'fyw-emulator-proof');
const VIEWER = device('phone-1', ['device.use', 'device.configure']);
const SEER = device('phone-2', ['device.use']);

const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
/** Waits for `ready`; a `ready` that itself never answers (a request that hangs) fails the step too, naming it. */
const until = async (what: string, ready: () => boolean | Promise<boolean>, seconds = 60): Promise<void> => {
  const deadline = Date.now() + seconds * 1000;
  console.log(`step: ${what}`);
  while (Date.now() < deadline) {
    const answered = await Promise.race([
      Promise.resolve(ready()).then(
        ok => (ok ? 'yes' : 'no'),
        error => `error: ${String(error)}`,
      ),
      sleep(Math.max(1, deadline - Date.now())).then(() => 'late'),
    ]);
    if (answered === 'yes') return;
    if (answered === 'late') break;
    // A failed request is a FAILURE with its own words, never a retry: the first error ends the test.
    if (answered.startsWith('error')) throw new Error(`${what}: ${answered}`);
    await sleep(50);
  }
  throw new Error(`never happened: ${what}`);
};
/** Test SETUP only (bring an app up): the worker never does this. */
const adb = (...args: string[]): string => {
  const ran = Bun.spawnSync([join(sdk, 'platform-tools', 'adb'), ...args], { stdout: 'pipe', stderr: 'pipe' });
  return new TextDecoder().decode(ran.stdout);
};

/** The pictures a stream carried, whole: serial → bytes (only those whose every chunk arrived), in arrival order. */
function pictures(
  frames: readonly (string | Uint8Array)[],
): { serial: number; width: number; height: number; jpeg: Uint8Array }[] {
  const parts = new Map<number, { total: number; width: number; height: number; chunks: Map<number, Uint8Array> }>();
  const order: number[] = [];
  for (const frame of frames) {
    if (typeof frame === 'string') continue;
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const serial = view.getUint32(1, false);
    if (!parts.has(serial)) {
      parts.set(serial, {
        total: view.getUint32(9, false),
        width: view.getUint16(5, false),
        height: view.getUint16(7, false),
        chunks: new Map(),
      });
      order.push(serial);
    }
    parts.get(serial)?.chunks.set(view.getUint32(13, false), frame.subarray(PICTURE_CHUNK_HEADER_BYTES));
  }
  const whole: { serial: number; width: number; height: number; jpeg: Uint8Array }[] = [];
  for (const serial of order) {
    const part = parts.get(serial);
    if (part === undefined) continue;
    const jpeg = new Uint8Array(part.total);
    let filled = 0;
    for (const [offset, chunk] of part.chunks) {
      jpeg.set(chunk, offset);
      filled += chunk.length;
    }
    if (filled === part.total) whole.push({ serial, width: part.width, height: part.height, jpeg });
  }
  return whole;
}

describe.skipIf(!REAL)('a real emulator over the real worker lane and the real daemon side', () => {
  test('listed, opened, a picture that changes, a tap and a swipe that do something, text typed and read back, keys, close', async () => {
    mkdirSync(proof, { recursive: true });
    const w = await workerOnRealLink({ ANDROID_HOME: sdk, PATH: process.env.PATH });
    let failure: unknown;
    try {
      // Setup of the EMPTY emulator: awake, no animations, the Settings app up.
      adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP');
      adb('shell', 'wm', 'dismiss-keyguard');
      for (const key of ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale'])
        adb('shell', 'settings', 'put', 'global', key, '0');
      adb('shell', 'am', 'start', '-n', 'com.android.settings/.Settings');
      // SETUP, not a retry of anything the worker does: the screen is read only once Settings really is in front (a dump taken
      // while an app is still starting is refused by uiautomator, and that is the phone's answer, not a fault).
      await until(
        'Settings is in front',
        () =>
          adb('shell', 'dumpsys', 'window').includes('mCurrentFocus=Window{') &&
          /mCurrentFocus=.*com\.android\.settings/.test(adb('shell', 'dumpsys', 'window')),
        60,
      );
      await sleep(2000);

      const phones = async () =>
        PhonesAnswerSchema.parse((await w.host.request('GET', '/v1/devices', { as: SEER })).json()).phones;
      await until(
        'an emulator is listed',
        async () => (await phones()).some(phone => phone.id.startsWith('emulator-')),
        120,
      );
      const listed = (await phones()).find(phone => phone.id.startsWith('emulator-'));
      expect(listed?.kind).toBe('android');
      const base = `/v1/devices/${WORKER}/${listed?.id}`;
      const size = /(\d+)x(\d+)/.exec(
        adb('shell', 'wm', 'size')
          .split('\n')
          .filter(line => line.includes('size'))
          .at(-1) ?? '',
      );
      expect([listed?.width, listed?.height]).toEqual([Number(size?.[1]), Number(size?.[2])]);

      console.log('step: open');
      expect((await w.host.request('POST', `${base}/open`, { as: VIEWER })).status).toBe(200);
      const stream = await w.host.socket(`${base}/stream`, { as: SEER });
      const shots = () => pictures(stream.frames);
      const pump = async (what: string, ready: () => boolean) =>
        await until(what, async () => {
          await w.host.clock.advance(100);
          return ready();
        });
      await pump('a picture arrives', () => shots().length >= 1);
      console.log('step: first picture');
      const first = shots()[0];
      expect(first?.jpeg.subarray(0, 3)).toEqual(new Uint8Array([0xff, 0xd8, 0xff]));
      expect([first?.width, first?.height]).toEqual([listed?.width, listed?.height]);
      writeFileSync(join(proof, '01-first.jpg'), first?.jpeg ?? new Uint8Array());

      const tree = async () =>
        TreeAnswerSchema.parse((await w.host.request('GET', `${base}/tree`, { as: SEER })).json()).nodes;
      const send = (message: unknown) => stream.handler?.fromClient(JSON.stringify(message));
      const tapAt = async (x: number, y: number) => {
        send({ t: 'touch', action: 'down', pointer: 0, x, y });
        await sleep(60);
        send({ t: 'touch', action: 'up', pointer: 0, x, y });
      };

      // The screen is "still" when two trees in a row are the same (a picture taken at a changing moment proves nothing).
      type Row = Awaited<ReturnType<typeof tree>>[number];
      const sig = (rows: readonly Row[]): string => JSON.stringify(rows.map(row => [row.role, row.label, row.bounds]));
      const still = async (what: string): Promise<readonly Row[]> => {
        let last = '';
        let rows: readonly Row[] = [];
        await until(
          what,
          async () => {
            rows = await tree();
            const now = sig(rows);
            const same = now === last && rows.length > 0;
            last = now;
            if (!same) await sleep(700);
            return same;
          },
          60,
        );
        await sleep(1500); // the last picture of the settled screen has left the lane
        await w.host.clock.advance(250);
        return rows;
      };
      const lastJpeg = (): Uint8Array => shots().at(-1)?.jpeg ?? new Uint8Array();
      const same = (x: Uint8Array, y: Uint8Array): boolean => String(Bun.hash(x)) === String(Bun.hash(y));

      // A TAP that visibly does something: the Settings home has a search bar; a tap on it opens the search page. The proof is the TREE
      // (the search page has an edit field), and the picture is kept only after the screen is still.
      const home = await still('the Settings home is still');
      const bar = home.find(node => /search/i.test(node.label));
      expect(bar).toBeDefined();
      const [bx = 0, by = 0, bw = 0, bh = 0] = bar?.bounds ?? [];
      const homeJpeg = lastJpeg();
      await tapAt(Math.round(bx + bw / 2), Math.round(by + bh / 2));
      console.log(
        `tap sent at (${String(Math.round(bx + bw / 2))},${String(Math.round(by + bh / 2))}) on row "${bar?.label}" role ${bar?.role} bounds ${JSON.stringify(bar?.bounds)}; home rows: ${JSON.stringify(home.map(row => [row.role, row.label.slice(0, 24), row.bounds]))}`,
      );
      await sleep(3000);
      const afterTapRows = await tree();
      console.log(
        `rows 3 s after the tap: ${JSON.stringify(afterTapRows.map(row => [row.role, row.label.slice(0, 24), row.bounds]))}`,
      );
      await until(
        'the tree shows the search page (an edit field)',
        async () => (await tree()).some(node => /EditText|SearchView|AutoComplete/i.test(node.role)),
        30,
      );
      await still('the search page is still');
      await pump('the picture after the tap differs from the Settings home', () => !same(lastJpeg(), homeJpeg));
      writeFileSync(join(proof, '02-after-tap.jpg'), lastJpeg());
      const afterTap = lastJpeg();

      // TEXT typed on the phone and READ BACK through the tree.
      send({ t: 'text', text: 'wifi' });
      await until(
        'the typed text is in the tree',
        async () => (await tree()).some(node => node.label.toLowerCase() === 'wifi'),
        60,
      );
      await still('the typed text is still');
      await pump('a picture that differs from the one after the tap', () => !same(lastJpeg(), afterTap));
      writeFileSync(join(proof, '03-typed.jpg'), shots().at(-1)?.jpeg ?? new Uint8Array());

      // KEYS: Back leaves the search page, and the typed text is gone from the tree.
      send({ t: 'key', key: 'back' });
      send({ t: 'key', key: 'back' });
      await until(
        'Back left the search page',
        async () => !(await tree()).some(node => node.label.toLowerCase() === 'wifi'),
        60,
      );

      // A SWIPE that visibly does something. Back left the search page: wait until the screen is STILL, read the tree, swipe, then
      // wait until the TREE says it moved (a row from the top is gone or higher, and a row from below is there); only then the picture,
      // and it must differ from the one before the swipe. Nothing is accepted on "one more picture arrived".
      const settled = await still('the Settings home is still after Back');
      const rowOf = (rows: readonly Row[], label: string) => rows.find(row => row.label === label);
      const topRow = settled.find(row => row.bounds[3] > 0 && /network|internet/i.test(row.label)) ?? settled[1];
      expect(topRow, 'a row near the top of the Settings list to watch').toBeDefined();
      const topY = topRow?.bounds[1] ?? 0;
      const labelsBefore = new Set(settled.map(row => row.label));
      const settledJpeg = lastJpeg();
      writeFileSync(join(proof, '04-before-swipe.jpg'), settledJpeg);
      const mid = Math.round((listed?.width ?? 1080) / 2);
      const h = listed?.height ?? 2400;
      console.log(
        `swipe sent: down (${String(mid)},${String(Math.round(h * 0.8))}) up (${String(mid)},${String(Math.round(h * 0.25))})`,
      );
      send({ t: 'touch', action: 'down', pointer: 0, x: mid, y: Math.round(h * 0.8) });
      await sleep(80);
      send({ t: 'touch', action: 'move', pointer: 0, x: mid, y: Math.round(h * 0.5) });
      send({ t: 'touch', action: 'up', pointer: 0, x: mid, y: Math.round(h * 0.25) });
      await until(
        'the tree says the list moved',
        async () => {
          const rows = await tree();
          const now = rowOf(rows, topRow?.label ?? '');
          const gone = now === undefined || now.bounds[1] < topY - 100;
          const fresh = rows.some(row => !labelsBefore.has(row.label));
          return gone && fresh;
        },
        30,
      );
      await still('the Settings list is still after the swipe');
      await pump('a picture that differs from the one before the swipe', () => !same(lastJpeg(), settledJpeg));
      writeFileSync(join(proof, '04-after-swipe.jpg'), lastJpeg());
      expect(same(lastJpeg(), settledJpeg)).toBe(false);

      // A LONG PRESS is accepted by the real adb (its effect depends on the screen): the worker said nothing went wrong.
      send({ t: 'touch', action: 'down', pointer: 0, x: mid, y: Math.round(h * 0.5) });
      await sleep(800);
      send({ t: 'touch', action: 'up', pointer: 0, x: mid, y: Math.round(h * 0.5) });
      await sleep(1500);
      expect(w.said.filter(line => line.includes('did not work'))).toEqual([]);

      expect((await w.host.request('POST', `${base}/close`, { as: VIEWER })).status).toBe(200);
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      // A stop that does not end in 10 s is SAID, and fails the test when nothing else failed; when something did, both are printed.
      w.stop();
      const began = Date.now();
      const stopped = await Promise.race([
        w.host.stop().then(() => 'stopped' as const),
        sleep(10_000).then(() => 'late' as const),
      ]);
      if (stopped === 'late') {
        const said = 'THE STOP DID NOT END IN 10 s: the daemon side (host.stop) was still waiting.';
        console.error(`${said}${failure === undefined ? '' : ` The test had already failed: ${String(failure)}`}`);
        if (failure === undefined) throw new Error(said);
      } else console.log(`stop: ended in ${String(Date.now() - began)} ms`);
    }
  }, 300_000);
});
