import { afterEach, describe, expect, test } from 'bun:test';
import { fakeSdk } from '../support/fake-sdk.ts';
import { png } from '../support/png.ts';
import { pause, realWorker, until } from '../support/real-worker.ts';

/**
 * THE REAL `agent/main.ts`, AS A PROCESS (`fyw run --offer android`, started as a person starts it) against the real daemon-side link:
 * the real session layer, the real rendezvous and the real Remotes registry (`support/real-worker.ts` says how the process reaches
 * them without any switch in the product). The test reads and writes the worker's `phones` lane as the Devices plugin does; Devices
 * has its own test of the lane in its package. `adb` is a fake PROGRAM that records its argv.
 */

const SERIAL = 'emulator-5554';
const OTHER = 'R5CT123ABC';
const DEVICES = `List of devices attached
${SERIAL}          device product:sdk model:Pixel_8 device:emu64 transport_id:1
${OTHER}             device usb:1-1 product:x model:Evil\u202e\u0001Name transport_id:2

`;
const TREE = `<?xml version='1.0'?><hierarchy rotation="0"><node text="Sign in" resource-id="" class="android.widget.Button" content-desc="" clickable="true" bounds="[10,20][110,70]" /><node text="evil&#1;&#8238;label ${'x'.repeat(400)}" class="android.widget.TextView" content-desc="" clickable="false" bounds="[0,100][360,160]" /></hierarchy>`;

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe('the real fyw process against a real daemon link', () => {
  test('listed, opened, a picture, tap, swipe, text, key, tree, close: the phones lane of the real program', async () => {
    const sdk = fakeSdk({ devices: DEVICES, size: 'Physical size: 360x720\n', screen: png(36, 72), tree: TREE });
    cleanups.push(sdk.remove);
    const w = await realWorker({ androidHome: sdk.sdk, extraEnv: { FAKE_PHONE_STATE: sdk.state } });
    cleanups.push(w.stop);

    // Listed: running and ready phones, cleaned names.
    await until('the phones are listed', () => (w.last('phones')?.phones.length ?? 0) === 2);
    expect(w.last('phones')?.phones.map(phone => [phone.id, phone.name, phone.width, phone.height])).toEqual([
      [SERIAL, 'Pixel 8', 360, 720],
      [OTHER, 'Evil Name', 360, 720],
    ]);

    // A phone never opened cannot be touched, whatever the daemon says.
    w.say({ t: 'touch', phone: OTHER, action: 'down', pointer: 0, x: 1, y: 1 });
    w.say({ t: 'touch', phone: OTHER, action: 'up', pointer: 0, x: 1, y: 1 });
    w.say({ t: 'text', phone: OTHER, text: 'nope' });
    w.say({ t: 'tree', req: 90, phone: OTHER });
    await until('the unopened tree is refused', () => w.answer(90) !== undefined);
    expect(w.answer(90)).toMatchObject({ ok: false });

    // Opened: a picture arrives, and a changed screen arrives as a new one.
    w.say({ t: 'open', req: 1, phone: SERIAL });
    await until('open answered', () => w.answer(1) !== undefined);
    expect(w.answer(1)).toMatchObject({ ok: true });
    await until('a picture arrives', () => w.pictures.length >= 1);
    expect(w.pictures[0]?.jpeg.subarray(0, 3)).toEqual(new Uint8Array([0xff, 0xd8, 0xff]));
    const seen = w.pictures.length;
    sdk.setScreen(png(36, 72, { color: [220, 40, 40] }));
    await until('the changed screen arrives', () => w.pictures.length > seen);

    const finger = (action: 'down' | 'up', x: number, y: number) =>
      w.say({ t: 'touch', phone: SERIAL, action, pointer: 0, x, y });
    finger('down', 100, 200);
    finger('up', 100, 200);
    finger('down', 180, 600);
    await pause(150);
    finger('up', 180, 200);
    w.say({ t: 'text', phone: SERIAL, text: 'hello world' });
    w.say({ t: 'key', phone: SERIAL, key: 'backspace' });
    w.say({ t: 'key', phone: SERIAL, key: 'rotate' });
    await until('every act ran', () => sdk.acts(SERIAL).filter(line => line.startsWith('shell input')).length >= 4);
    const acts = sdk.acts(SERIAL);
    expect(acts[0]).toBe('shell input tap 100 200');
    expect(acts[1]).toMatch(/^shell input swipe 180 600 180 200 \d+$/);
    expect(acts.slice(2, 4)).toEqual(["shell input text 'hello%sworld'", 'shell input keyevent 67']);

    w.say({ t: 'tree', req: 7, phone: SERIAL });
    await until('the tree arrives', () => w.last('tree')?.req === 7);
    const rows = w.last('tree')?.nodes ?? [];
    expect(rows[0]).toMatchObject({ role: 'Button', label: 'Sign in', bounds: [10, 20, 100, 50] });
    expect(rows[1]?.label.startsWith('evil label')).toBe(true);

    expect(sdk.shots(OTHER)).toBe(0);
    expect(sdk.acts(OTHER)).toEqual([]);

    w.say({ t: 'close', req: 8, phone: SERIAL });
    await until('close answered', () => w.answer(8) !== undefined);
    await pause(500);
    const after = sdk.shots(SERIAL);
    await pause(900);
    expect(sdk.shots(SERIAL)).toBe(after);
    // The program is still alive and linked: a phone's trouble never ends its link, and it logged no text and no position.
    expect(w.child.exitCode).toBeNull();
    expect(w.output()).not.toMatch(/hello|100 200/);
  }, 120_000);
});
