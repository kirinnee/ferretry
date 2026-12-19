import { describe, expect, test } from 'bun:test';
import { advertise } from '../../agent/advertise.ts';
import { createAppleDriver } from '../../agent/drivers/apple/driver.ts';
import { appleSystem } from '../../agent/drivers/apple/system.ts';
import { failed, fakeApple, mac, ok, OFF, PAD, PHONE, PNG, WATCH, type AppleCall } from '../support/fake-simctl.ts';

const is = (call: AppleCall, ...args: string[]) => args.every((word, at) => call.args[at] === word);

describe('listing what exists', () => {
  test('simulators are the available iOS, iPadOS and watchOS ones; an iPad is told apart by name', async () => {
    const { ports, calls } = fakeApple(mac());
    expect(await createAppleDriver(ports).simulators()).toEqual({
      ok: true,
      value: [
        { udid: PHONE, name: 'iPhone 15', family: 'ios', booted: true },
        { udid: OFF, name: 'iPhone SE', family: 'ios', booted: false },
        { udid: PAD, name: 'iPad Pro (11-inch)', family: 'ipados', booted: true },
        { udid: WATCH, name: 'Apple Watch Series 9', family: 'watchos', booted: true },
      ],
    });
    expect(calls).toEqual([{ tool: 'xcrun', args: ['simctl', 'list', 'devices', 'available', '--json'] }]);
  });

  test('a Mac with no simulator says why, in one sentence', async () => {
    const none = ok(JSON.stringify({ devices: {} }));
    expect(await createAppleDriver(fakeApple(() => none).ports).count()).toEqual({
      counts: {},
      note: 'Xcode lists no iOS, iPadOS or watchOS simulator on this machine.',
    });
  });

  test('the count is by family; the TV and an unavailable one are not counted', async () => {
    expect(await createAppleDriver(fakeApple(mac()).ports).count()).toEqual({
      counts: { ios: 2, ipados: 1, watchos: 1 },
    });
  });

  test.each([
    ['not JSON', ok('nope')],
    ['another shape', ok('{"devices":3}')],
    ['too large', { ...ok('{}'), truncated: true }],
  ])('a list that is %s is one sentence', async (_name, answer) => {
    const done = await createAppleDriver(fakeApple(() => answer).ports).simulators();
    expect(done.ok).toBe(false);
  });
});

describe('a machine without Xcode or idb offers nothing', () => {
  const missing = { code: undefined, stdout: new Uint8Array(), stderr: '', missing: true } as const;

  test('no xcrun: no counts, and a note', async () => {
    expect(await createAppleDriver(fakeApple(() => missing).ports).count()).toEqual({
      counts: {},
      note: 'xcrun is not installed on this machine: simulators need a Mac with Xcode.',
    });
  });

  test('no idb: a tap is one sentence saying what to install', async () => {
    const { ports } = fakeApple(call => (call.tool === 'idb' ? missing : mac()(call)));
    const done = await createAppleDriver(ports).tap(PHONE, 1, 2);
    expect(done).toEqual({
      ok: false,
      sentence:
        'idb is not installed on this machine, or is not on its PATH: install idb and idb_companion to tap or read the screen.',
    });
  });

  test('on a Linux worker the real port reports a missing tool rather than throwing', async () => {
    const result = await appleSystem().run('xcrun', ['--version'], { timeoutMs: 5_000, maxBytes: 1_024 });
    // Linux here has no xcrun; on a Mac this is a real answer: either way it is a result, not an exception.
    expect(result.missing === true || result.code === 0 || typeof result.code === 'number').toBe(true);
  });
});

describe('boot and shutdown, only of simulators that already exist', () => {
  test('boot runs exactly `simctl boot <listed id>`', async () => {
    const { ports, calls } = fakeApple(mac());
    expect(await createAppleDriver(ports).boot(OFF.toLowerCase())).toEqual({ ok: true, value: undefined });
    expect(calls.at(-1)).toEqual({ tool: 'xcrun', args: ['simctl', 'boot', OFF] });
  });

  test('an id nobody listed is refused, and nothing is created', async () => {
    const { ports, calls } = fakeApple(mac());
    const done = await createAppleDriver(ports).boot('99999999-AAAA-BBBB-CCCC-999999999999');
    expect(done).toEqual({
      ok: false,
      sentence: 'There is no simulator with that id on this machine, and this does not create one.',
    });
    expect(calls.every(call => is(call, 'simctl', 'list'))).toBe(true);
  });

  test('a booted one is not booted again, a shut one is not shut down again', async () => {
    const driver = createAppleDriver(fakeApple(mac()).ports);
    expect(await driver.boot(PHONE)).toEqual({ ok: false, sentence: 'The simulator "iPhone 15" is already booted.' });
    expect(await driver.shutdown(OFF)).toEqual({ ok: false, sentence: 'The simulator "iPhone SE" is not booted.' });
  });

  test('shutdown runs exactly `simctl shutdown <id>`', async () => {
    const { ports, calls } = fakeApple(mac());
    expect(await createAppleDriver(ports).shutdown(PAD)).toEqual({ ok: true, value: undefined });
    expect(calls.at(-1)).toEqual({ tool: 'xcrun', args: ['simctl', 'shutdown', PAD] });
  });

  test('nothing the driver can be asked to run is create, erase or delete', async () => {
    const { ports, calls } = fakeApple(mac());
    const driver = createAppleDriver(ports);
    await driver.boot(OFF);
    await driver.shutdown(PHONE);
    await driver.screenshot(PHONE);
    await driver.tap(PHONE, 1, 1);
    await driver.tree(PHONE);
    const verbs = calls.filter(call => call.tool === 'xcrun').map(call => call.args[1]);
    expect(
      verbs.filter(verb => ['create', 'erase', 'delete', 'clone', 'install', 'uninstall'].includes(verb ?? '')),
    ).toEqual([]);
  });
});

describe('the screen picture', () => {
  test('is a PNG read from simctl on stdout', async () => {
    const { ports, calls } = fakeApple(mac(call => (is(call, 'simctl', 'io') ? ok(PNG) : ok())));
    expect(await createAppleDriver(ports).screenshot(PHONE)).toEqual({ ok: true, value: PNG });
    expect(calls.at(-1)).toEqual({ tool: 'xcrun', args: ['simctl', 'io', PHONE, 'screenshot', '--type=png', '-'] });
  });

  test.each([
    ['something that is not a picture', ok('hello'), /did not give a picture/],
    ['too large', { ...ok(PNG), truncated: true }, /larger than this link will carry/],
    ['an error', failed('Invalid device: x'), /^Taking the screen picture failed: Invalid device: x\.$/],
  ])('%s is one sentence', async (_name, answer, pattern) => {
    const done = await createAppleDriver(
      fakeApple(mac(call => (is(call, 'simctl', 'io') ? answer : ok()))).ports,
    ).screenshot(PHONE);
    expect(done.ok).toBe(false);
    if (!done.ok) expect(done.sentence).toMatch(pattern);
  });

  test('a simulator that is not booted gives no picture', async () => {
    const done = await createAppleDriver(fakeApple(mac()).ports).screenshot(OFF);
    expect(done).toEqual({ ok: false, sentence: 'The simulator "iPhone SE" is not booted.' });
  });
});

describe('touch and the text tree', () => {
  test('tap, swipe, text and button are fixed argv arrays on the listed id', async () => {
    const { ports, calls } = fakeApple(mac());
    const driver = createAppleDriver(ports);
    await driver.tap(PHONE, 10, 20);
    await driver.swipe(PHONE, [1, 2], [3, 4]);
    await driver.type(PHONE, 'hi there');
    await driver.key(PHONE, 'home');
    expect(calls.filter(call => call.tool === 'idb').map(call => call.args)).toEqual([
      ['ui', 'tap', '--udid', PHONE, '10', '20'],
      ['ui', 'swipe', '--udid', PHONE, '1', '2', '3', '4', '--duration', '0.3'],
      ['ui', 'text', '--udid', PHONE, '--', 'hi there'],
      ['ui', 'button', '--udid', PHONE, 'HOME'],
    ]);
  });

  test('injection attempts stay data: in an id, in text, in a position, in a button name', async () => {
    const { ports, calls } = fakeApple(mac());
    const driver = createAppleDriver(ports);
    expect((await driver.tap(`${PHONE}; reboot`, 1, 1)).ok).toBe(false);
    expect((await driver.tap('--all', 1, 1)).ok).toBe(false);
    expect((await driver.tap(PHONE, Number.NaN, 1)).ok).toBe(false);
    expect((await driver.tap(PHONE, 1, -1)).ok).toBe(false);
    expect((await driver.key(PHONE, '$(reboot)')).ok).toBe(false);
    expect(calls).toEqual([]);
    await driver.type(PHONE, '$(reboot) `id` ; | & > x --udid');
    expect(calls.at(-1)).toEqual({
      tool: 'idb',
      args: ['ui', 'text', '--udid', PHONE, '--', '$(reboot) `id` ; | & > x --udid'],
    });
  });

  test('an Apple Watch takes a picture and a tap, and nothing else', async () => {
    const { ports, calls } = fakeApple(mac(call => (is(call, 'simctl', 'io') ? ok(PNG) : ok())));
    const driver = createAppleDriver(ports);
    expect((await driver.screenshot(WATCH)).ok).toBe(true);
    expect((await driver.tap(WATCH, 5, 5)).ok).toBe(true);
    const only = { ok: false, sentence: 'An Apple Watch simulator takes taps and pictures only.' } as const;
    expect(await driver.swipe(WATCH, [1, 2], [3, 4])).toEqual(only);
    expect(await driver.type(WATCH, 'x')).toEqual(only);
    expect(await driver.key(WATCH, 'home')).toEqual(only);
    expect(await driver.tree(WATCH)).toEqual(only);
    expect(calls.filter(call => call.tool === 'idb').map(call => call.args[1])).toEqual(['tap']);
  });

  test('the text tree is `idb ui describe-all --json`, read as data', async () => {
    const tree = JSON.stringify([{ AXLabel: 'OK', type: 'Button' }]);
    const { ports, calls } = fakeApple(mac(call => (call.tool === 'idb' ? ok(tree) : ok())));
    expect(await createAppleDriver(ports).tree(PAD)).toEqual({
      ok: true,
      value: [{ text: '', description: 'OK', id: '', kind: 'Button', bounds: '', clickable: true }],
    });
    expect(calls.at(-1)).toEqual({ tool: 'idb', args: ['ui', 'describe-all', '--udid', PAD, '--json'] });
    const big = await createAppleDriver(fakeApple(mac(() => ({ ...ok(tree), truncated: true }))).ports).tree(PAD);
    expect(big.ok).toBe(false);
  });
});

describe('every failure is one sentence', () => {
  test.each([
    [
      'a timeout',
      { code: undefined, stdout: new Uint8Array(), stderr: '', timedOut: true },
      /^The tap took too long, so it was stopped\.$/,
    ],
    [
      'an idb error with control characters',
      failed('error: no\u001b[31m companion\u0007\nsecond line'),
      /^The tap failed: error: no.*companion\.$/,
    ],
  ])('%s', async (_name, result, pattern) => {
    const done = await createAppleDriver(fakeApple(mac(call => (call.tool === 'idb' ? result : ok()))).ports).tap(
      PHONE,
      1,
      1,
    );
    expect(done.ok).toBe(false);
    if (!done.ok) {
      expect(done.sentence).toMatch(pattern);
      expect(done.sentence).not.toMatch(/\p{Cc}/u);
    }
  });
});

describe('what the hello says for Apple', () => {
  const say = () => undefined;
  test('ios, ipados and watchos × N from what simctl lists, worked out at the dial', async () => {
    const driver = createAppleDriver(fakeApple(mac()).ports);
    expect(
      await advertise({
        requested: ['ios', 'ipados', 'watchos', 'proxy'],
        androidCount: async () => ({ count: 0 }),
        appleCounts: () => driver.count(),
        say,
      }),
    ).toEqual({ offers: ['ios', 'ipados', 'watchos', 'proxy'], counts: { ios: 2, ipados: 1, watchos: 1 } });
  });

  test('a family with no simulator is left out with one line; simctl is asked once', async () => {
    const lines: string[] = [];
    let asked = 0;
    const ad = await advertise({
      requested: ['ios', 'watchos', 'browser'],
      androidCount: async () => ({ count: 0 }),
      appleCounts: async () => {
        asked += 1;
        return { counts: { ios: 1 } };
      },
      say: line => lines.push(line),
    });
    expect(ad).toEqual({ offers: ['ios', 'browser'], counts: { ios: 1 } });
    expect(lines).toEqual(['Not offering watchos: no watchos simulator is defined here.']);
    expect(asked).toBe(1);
  });

  test('a Linux worker offers nothing Apple, and says why', async () => {
    const lines: string[] = [];
    const driver = createAppleDriver(
      fakeApple(() => ({ code: undefined, stdout: new Uint8Array(), stderr: '', missing: true })).ports,
    );
    const ad = await advertise({
      requested: ['ios', 'proxy'],
      androidCount: async () => ({ count: 0 }),
      appleCounts: () => driver.count(),
      say: line => lines.push(line),
    });
    expect(ad.offers).toEqual(['proxy']);
    expect(lines).toEqual([
      'Not offering ios: xcrun is not installed on this machine: simulators need a Mac with Xcode.',
    ]);
  });

  test('without an Apple port nothing Apple is offered', async () => {
    const lines: string[] = [];
    await advertise({
      requested: ['ios', 'proxy'],
      androidCount: async () => ({ count: 0 }),
      say: line => lines.push(line),
    });
    expect(lines).toEqual(['Not offering ios: this worker cannot show Apple simulators.']);
  });

  test('a count past the hello bound is held to it', async () => {
    const ad = await advertise({
      requested: ['ios', 'android'],
      androidCount: async () => ({ count: 500 }),
      appleCounts: async () => ({ counts: { ios: 100 } }),
      say,
    });
    expect(ad.counts).toEqual({ ios: 64, android: 64 });
  });
});
