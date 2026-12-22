import { describe, expect, test } from 'bun:test';
import { APK_MAX_BYTES, createAndroidDriver } from '../../agent/drivers/android/driver.ts';
import { advertise } from '../../agent/advertise.ts';
import { failed, fakeAndroid, ok, PNG, type Call } from '../support/fake-adb.ts';

const DEVICES = `List of devices attached
emulator-5554          device product:sdk model:Pixel_8 device:emu64 transport_id:1
R5CT123ABC             device usb:1-1 product:x model:SM_G991B transport_id:2
0123456789             unauthorized usb:1-2 transport_id:3

`;
const is = (call: Call, ...args: string[]) => args.every((word, at) => call.args[at] === word);

/** A phone machine: two AVDs defined, one of them running as emulator-5554, plus the USB phones above. */
const machine = (call: Call) => {
  if (call.tool === 'emulator') return ok('Pixel_8\nPixel_Tablet\n');
  if (is(call, 'devices')) return ok(DEVICES);
  if (is(call, '-s', 'emulator-5554', 'emu', 'avd', 'name')) return ok('Pixel_8\nOK\n');
  return ok();
};

describe('listing what exists', () => {
  test('phones are what adb lists, the header and the noise skipped', async () => {
    const { ports, calls } = fakeAndroid(machine);
    expect(await createAndroidDriver(ports).phones()).toEqual({
      ok: true,
      value: [
        { serial: 'emulator-5554', state: 'device', emulator: true, model: 'Pixel_8', transport: '1' },
        { serial: 'R5CT123ABC', state: 'device', emulator: false, model: 'SM_G991B', transport: '2' },
        { serial: '0123456789', state: 'unauthorized', emulator: false, transport: '3' },
      ],
    });
    expect(calls).toEqual([{ tool: 'adb', args: ['devices', '-l'] }]);
  });

  test('AVDs are the ones already defined, with the serial of the running one', async () => {
    const { ports } = fakeAndroid(machine);
    expect(await createAndroidDriver(ports).avds()).toEqual({
      ok: true,
      value: [{ name: 'Pixel_8', serial: 'emulator-5554' }, { name: 'Pixel_Tablet' }],
    });
  });

  test('the count is defined AVDs plus ready USB phones; a running emulator is not counted twice', async () => {
    const { ports } = fakeAndroid(machine);
    expect(await createAndroidDriver(ports).count()).toEqual({ count: 3 });
  });

  test('a machine with nothing says why, in one sentence', async () => {
    const { ports } = fakeAndroid(call => (call.tool === 'emulator' ? ok('') : ok('List of devices attached\n\n')));
    expect(await createAndroidDriver(ports).count()).toEqual({
      count: 0,
      note: 'adb sees no emulator defined here and no phone plugged in.',
    });
  });
});

describe('starting and stopping emulators that already exist', () => {
  test('start launches exactly the AVD asked for, with a fixed argv', async () => {
    const { ports, launched } = fakeAndroid(machine);
    expect(await createAndroidDriver(ports).startAvd('Pixel_Tablet')).toEqual({ ok: true, value: undefined });
    expect(launched).toEqual([
      ['-avd', 'Pixel_Tablet', '-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot-save'],
    ]);
  });

  test('never creates one: an unknown name, a running one and an injected name are all sentences and launch nothing', async () => {
    const { ports, launched } = fakeAndroid(machine);
    const driver = createAndroidDriver(ports);
    expect(await driver.startAvd('Nope')).toEqual({
      ok: false,
      sentence: 'There is no emulator named "Nope" on this machine, and this does not create one.',
    });
    expect(await driver.startAvd('Pixel_8')).toEqual({
      ok: false,
      sentence: 'The emulator "Pixel_8" is already running.',
    });
    expect((await driver.startAvd('x -wipe-data')).ok).toBe(false);
    expect((await driver.startAvd('-wipe-data')).ok).toBe(false);
    expect(launched).toEqual([]);
  });

  test('stop kills the emulator by its serial, and only a running one', async () => {
    const { ports, calls } = fakeAndroid(machine);
    const driver = createAndroidDriver(ports);
    expect(await driver.stopAvd('Pixel_Tablet')).toEqual({
      ok: false,
      sentence: 'The emulator "Pixel_Tablet" is not running.',
    });
    expect(await driver.stopAvd('Pixel_8')).toEqual({ ok: true, value: undefined });
    expect(calls.at(-1)).toEqual({ tool: 'adb', args: ['-s', 'emulator-5554', 'emu', 'kill'] });
  });
});

describe('seeing and driving the screen', () => {
  test('a screen picture is the PNG adb gave, from exec-out', async () => {
    const { ports, calls } = fakeAndroid(() => ok(PNG));
    expect(await createAndroidDriver(ports).screenshot('emulator-5554')).toEqual({ ok: true, value: PNG });
    expect(calls).toEqual([{ tool: 'adb', args: ['-s', 'emulator-5554', 'exec-out', 'screencap', '-p'] }]);
  });

  test('bytes that are not a picture, and one too large, are sentences', async () => {
    const notPicture = createAndroidDriver(fakeAndroid(() => ok('error: device offline')).ports);
    expect((await notPicture.screenshot('emulator-5554')).ok).toBe(false);
    const huge = createAndroidDriver(fakeAndroid(() => ({ ...ok(PNG), truncated: true })).ports);
    expect(await huge.screenshot('emulator-5554')).toEqual({
      ok: false,
      sentence: 'The screen picture is larger than this link will carry.',
    });
  });

  test('tap, swipe and key are argv arrays of checked numbers', async () => {
    const { ports, calls } = fakeAndroid();
    const driver = createAndroidDriver(ports);
    await driver.tap('R5CT123ABC', 100, 200);
    await driver.swipe('R5CT123ABC', [1, 2], [3, 4], 250);
    await driver.key('R5CT123ABC', 'recents');
    expect(calls.map(call => call.args)).toEqual([
      ['-s', 'R5CT123ABC', 'shell', 'input', 'tap', '100', '200'],
      ['-s', 'R5CT123ABC', 'shell', 'input', 'swipe', '1', '2', '3', '4', '250'],
      ['-s', 'R5CT123ABC', 'shell', 'input', 'keyevent', '187'],
    ]);
  });

  test('typed text is ONE argv word, quoted for the phone: injection stays data', async () => {
    const { ports, calls } = fakeAndroid();
    await createAndroidDriver(ports).type('emulator-5554', "'; rm -rf /sdcard; echo '");
    expect(calls).toEqual([
      {
        tool: 'adb',
        args: ['-s', 'emulator-5554', 'shell', 'input', 'text', `''\\'';%srm%s-rf%s/sdcard;%secho%s'\\'''`],
      },
    ]);
    expect(calls[0]?.args).toHaveLength(6);
  });

  test('an injected serial, key or number reaches adb as nothing at all', async () => {
    const { ports, calls } = fakeAndroid();
    const driver = createAndroidDriver(ports);
    const refusals = [
      await driver.tap('emulator-5554; reboot', 1, 1),
      await driver.tap('--help', 1, 1),
      await driver.screenshot('$(id)'),
      await driver.key('emulator-5554', 'home; reboot'),
      await driver.tap('emulator-5554', Number.NaN, 1),
      await driver.type('emulator-5554', 'a\nb'),
    ];
    expect(refusals.every(done => !done.ok)).toBe(true);
    expect(calls).toEqual([]);
  });

  test('the text tree is read from uiautomator over exec-out', async () => {
    const dump = `<hierarchy><node text="Hi" content-desc="" clickable="false" class="a.B" bounds="[0,0][1,1]" /></hierarchy>UI hierchary dumped to: /dev/tty`;
    const { ports, calls } = fakeAndroid(() => ok(dump));
    const tree = await createAndroidDriver(ports).tree('emulator-5554');
    expect(tree).toMatchObject({ ok: true, value: [{ text: 'Hi', kind: 'B' }] });
    expect(calls[0]?.args).toEqual(['-s', 'emulator-5554', 'exec-out', 'uiautomator', 'dump', '/dev/tty']);
  });

  test('the tree is given up on before the daemon gives up on its own wait (10 s), and the caller’s signal goes along', async () => {
    const { ports, limitsOf } = fakeAndroid(() => ok('<hierarchy></hierarchy>'));
    const stop = new AbortController();
    await createAndroidDriver(ports).tree('emulator-5554', stop.signal);
    expect(limitsOf[0]?.timeoutMs).toBeLessThanOrEqual(9_000);
    expect(limitsOf[0]?.signal).toBe(stop.signal);
  });
});

describe('installing an app the daemon sent', () => {
  const apk = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9, 9]);

  test('goes into an emulator from a private file, which is removed after', async () => {
    const { ports, calls, files } = fakeAndroid();
    expect(await createAndroidDriver(ports).install('emulator-5554', apk)).toEqual({ ok: true, value: undefined });
    expect(calls).toEqual([
      { tool: 'adb', args: ['-s', 'emulator-5554', 'install', '-r', '/tmp/fyw-apk-test/app.apk'] },
    ]);
    expect(files.map(file => file.removed)).toEqual([true]);
  });

  test('the file is removed when the install fails, and the failure is one sentence', async () => {
    const { ports, files } = fakeAndroid(() =>
      failed('adb: failed to install app.apk: Failure [INSTALL_FAILED_OLDER_SDK]'),
    );
    expect(await createAndroidDriver(ports).install('emulator-5554', apk)).toEqual({
      ok: false,
      sentence: 'The install failed: adb: failed to install app.apk: Failure [INSTALL_FAILED_OLDER_SDK].',
    });
    expect(files.map(file => file.removed)).toEqual([true]);
  });

  test.each([
    ['a real phone', 'R5CT123ABC', apk, 'Apps are installed into emulators only, never into a real phone.'],
    ['something that is not an app', 'emulator-5554', new Uint8Array([1, 2, 3, 4]), 'That is not an Android app file.'],
    [
      'an app past the size cap',
      'emulator-5554',
      Object.assign(new Uint8Array(APK_MAX_BYTES + 1), apk),
      'That app is larger than the 200 MB this will install.',
    ],
  ])('refuses %s without writing a file or running adb', async (_name, serial, bytes, sentence) => {
    const { ports, calls, files } = fakeAndroid();
    expect(await createAndroidDriver(ports).install(serial, bytes)).toEqual({ ok: false, sentence });
    expect(calls).toEqual([]);
    expect(files).toEqual([]);
  });
});

describe('every failure is one sentence', () => {
  test.each([
    ['adb missing', { code: undefined, stdout: new Uint8Array(), stderr: '', missing: true }, /adb is not installed/],
    ['a timeout', { code: undefined, stdout: new Uint8Array(), stderr: '', timedOut: true }, /took too long/],
    [
      'an adb error with control characters',
      failed('error: device\u001b[31m offline\u0007\nsecond line'),
      /^The tap failed: error: device.*offline\.$/,
    ],
  ])('%s', async (_name, result, pattern) => {
    const done = await createAndroidDriver(fakeAndroid(() => result).ports).tap('emulator-5554', 1, 1);
    expect(done.ok).toBe(false);
    if (!done.ok) {
      expect(done.sentence).toMatch(pattern);
      expect(done.sentence).not.toMatch(/\p{Cc}/u);
    }
  });
});

describe('what the hello says', () => {
  test('android × N from what adb sees, worked out at the dial', async () => {
    const say: string[] = [];
    expect(
      await advertise({
        requested: ['browser', 'android'],
        androidCount: async () => ({ count: 3 }),
        say: line => say.push(line),
      }),
    ).toEqual({ offers: ['browser', 'android'], counts: { android: 3 } });
    expect(say).toEqual([]);
  });

  test('android with no phone behind it is left out, with the reason', async () => {
    const say: string[] = [];
    const ad = await advertise({
      requested: ['browser', 'android'],
      androidCount: async () => ({ count: 0, note: 'adb is not installed.' }),
      say: line => say.push(line),
    });
    expect(ad).toEqual({ offers: ['browser'], counts: {} });
    expect(say).toEqual(['Not offering android: adb is not installed.']);
  });

  test('offering only what is not there fails the dial rather than saying nothing', async () => {
    await expect(
      advertise({ requested: ['android'], androidCount: async () => ({ count: 0 }), say: () => undefined }),
    ).rejects.toThrow('nothing this machine offers is available right now');
  });
});
