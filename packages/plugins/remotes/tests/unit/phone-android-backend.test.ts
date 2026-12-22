import { describe, expect, test } from 'bun:test';
import { androidBackend } from '../../agent/phones/android.ts';
import { createAndroidDriver } from '../../agent/drivers/android/driver.ts';
import { PNG, fakeAndroid, ok, type Call } from '../support/fake-adb.ts';

const DEVICES = `List of devices attached
emulator-5554          device product:sdk model:Pixel_8 device:emu64 transport_id:1
emulator-5556          device product:sdk device:emu64 transport_id:4
R5CT123ABC             device usb:1-1 product:x model:SM_G991B transport_id:2
0123456789             unauthorized usb:1-2 transport_id:3
BOOTING0001            offline transport_id:5

`;
const is = (call: Call, ...args: string[]) => args.every((word, at) => call.args[at] === word);
const answer = (call: Call) => {
  if (is(call, 'devices')) return ok(DEVICES);
  if (call.args.slice(2).join(' ') === 'shell wm size') {
    if (call.args[1] === 'emulator-5556') return ok('Physical size: 1080x2400\nOverride size: 720x1600\n');
    if (call.args[1] === 'R5CT123ABC')
      return { code: 1, stdout: new Uint8Array(), stderr: 'error: device still booting' };
    return ok('Physical size: 1080x2400\n');
  }
  if (call.args.includes('screencap')) return ok(PNG);
  return ok();
};

describe('the Android backend', () => {
  test('lists only phones that are running AND ready, named for a person, with their real size', async () => {
    const { ports } = fakeAndroid(answer);
    const listed = await androidBackend(createAndroidDriver(ports)).list();
    expect(listed).toEqual({
      ok: true,
      value: [
        { id: 'emulator-5554', kind: 'android', name: 'Pixel 8', width: 1080, height: 2400 },
        { id: 'emulator-5556', kind: 'android', name: 'Emulator 5556', width: 720, height: 1600 },
      ],
    });
  });

  test('the keys are the contract’s names: backspace is Android’s delete, and the buttons go to the right phone', async () => {
    const { ports, calls } = fakeAndroid(answer);
    const backend = androidBackend(createAndroidDriver(ports));
    await backend.key('emulator-5554', 'backspace');
    await backend.key('emulator-5554', 'recents');
    await backend.tap('emulator-5554', 10, 20);
    await backend.longPress('emulator-5554', 10, 20, 800);
    await backend.swipe('emulator-5554', [1, 2], [3, 4], 250);
    await backend.type('emulator-5554', 'a b');
    expect(calls.map(call => call.args.slice(2).join(' '))).toEqual([
      'shell input keyevent 67',
      'shell input keyevent 187',
      'shell input tap 10 20',
      'shell input swipe 10 20 10 20 800',
      'shell input swipe 1 2 3 4 250',
      "shell input text 'a%sb'",
    ]);
  });

  test('the text tree comes back as a corner and a size, whatever the dump said', async () => {
    const dump = `<?xml version='1.0'?><hierarchy rotation="0"><node index="0" text="Sign in" resource-id="" class="android.widget.Button" content-desc="" clickable="true" bounds="[100,200][400,260]" /><node text="" content-desc="Logo" class="android.widget.ImageView" clickable="false" bounds="garbage" /></hierarchy>UI hierchary dumped to: /dev/tty`;
    const { ports } = fakeAndroid(call => (call.args.includes('uiautomator') ? ok(dump) : answer(call)));
    const read = await androidBackend(createAndroidDriver(ports)).tree('emulator-5554');
    expect(read).toEqual({
      ok: true,
      value: [{ role: 'Button', label: 'Sign in', x: 100, y: 200, width: 300, height: 60, tappable: true }],
    });
  });

  test('a driver’s sentence is the answer', async () => {
    const { ports } = fakeAndroid(() => ({ code: 1, stdout: new Uint8Array(), stderr: 'error: closed' }));
    const result = await androidBackend(createAndroidDriver(ports)).tap('emulator-5554', 1, 1);
    expect(result.ok).toBe(false);
  });
});
