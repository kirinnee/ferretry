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

const signal = new AbortController().signal;

describe('the Android backend', () => {
  test('a phone that is already known stays listed when one `wm size` fails, and its size is not read again; a new phone that cannot say its size is not listed', async () => {
    let failing = false;
    const reads: string[] = [];
    const { ports } = fakeAndroid(call => {
      if (call.args.join(' ').endsWith('shell wm size')) {
        reads.push(call.args[1] ?? '');
        if (failing) return { code: 1, stdout: new Uint8Array(), stderr: 'error: busy' };
      }
      return answer(call);
    });
    const backend = androidBackend(createAndroidDriver(ports));
    const first = await backend.list(signal);
    expect(first.ok && first.value.map(phone => phone.id)).toEqual(['emulator-5554', 'emulator-5556']);
    reads.length = 0;
    failing = true;
    const second = await backend.list(signal);
    expect(second.ok && second.value.map(phone => phone.id)).toEqual(['emulator-5554', 'emulator-5556']);
    expect(second.ok && second.value[1]?.width).toBe(720);
    expect(reads).toEqual(['R5CT123ABC']);
  });

  test('typed text is split so what can be typed is typed, and a character that cannot be typed fails alone', async () => {
    const { ports, calls } = fakeAndroid(answer);
    const backend = androidBackend(createAndroidDriver(ports));
    const typed = await backend.type('emulator-5554', 'h é l', signal);
    expect(typed.ok).toBe(false);
    expect(calls.map(call => call.args.slice(2).join(' '))).toEqual([
      "shell input text 'h%s'",
      "shell input text '%sl'",
    ]);
    calls.length = 0;
    const percent = await backend.type('emulator-5554', '50%sale', signal);
    expect(percent.ok).toBe(true);
    expect(calls.map(call => call.args.slice(2).join(' '))).toEqual([
      "shell input text '50%'",
      "shell input text 'sale'",
    ]);
    calls.length = 0;
    expect((await backend.type('emulator-5554', 'ab', signal)).ok).toBe(true);
    expect(calls.length).toBe(1);
  });

  test('lists only phones that are running AND ready, named for a person, with their real size', async () => {
    const { ports } = fakeAndroid(answer);
    const listed = await androidBackend(createAndroidDriver(ports)).list(signal);
    expect(listed).toEqual({
      ok: true,
      value: [
        { id: 'emulator-5554', kind: 'android', name: 'Pixel 8', width: 1080, height: 2400, generation: '1' },
        { id: 'emulator-5556', kind: 'android', name: 'Emulator 5556', width: 720, height: 1600, generation: '4' },
      ],
    });
  });

  test('the keys are the contract’s names: backspace is Android’s delete, and the buttons go to the right phone', async () => {
    const { ports, calls } = fakeAndroid(answer);
    const backend = androidBackend(createAndroidDriver(ports));
    await backend.key('emulator-5554', 'backspace', signal);
    await backend.key('emulator-5554', 'recents', signal);
    await backend.tap('emulator-5554', 10, 20, signal);
    await backend.longPress('emulator-5554', 10, 20, 800, signal);
    await backend.swipe('emulator-5554', [1, 2], [3, 4], 250, signal);
    await backend.type('emulator-5554', 'a b', signal);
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
    const read = await androidBackend(createAndroidDriver(ports)).tree('emulator-5554', signal);
    expect(read).toEqual({
      ok: true,
      value: [{ role: 'Button', label: 'Sign in', x: 100, y: 200, width: 300, height: 60, tappable: true }],
    });
  });

  test('a driver’s sentence is the answer', async () => {
    const { ports } = fakeAndroid(() => ({ code: 1, stdout: new Uint8Array(), stderr: 'error: closed' }));
    const result = await androidBackend(createAndroidDriver(ports)).tap('emulator-5554', 1, 1, signal);
    expect(result.ok).toBe(false);
  });
});
