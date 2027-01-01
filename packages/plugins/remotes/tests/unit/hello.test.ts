import { describe, expect, test } from 'bun:test';
import { PairedDeviceIdSchema } from '@ferretry/plugin-access/contract';
import {
  HELLO_MAX_BYTES,
  isDeviceIdShaped,
  parseHello,
  REMOTE_CAPABILITIES,
  REMOTES_PROTOCOL,
} from '../../contract/index.ts';

const hello = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ t: 'hello', protocol: REMOTES_PROTOCOL, name: 'build box', capabilities: ['android'], ...over });

describe('a worker hello', () => {
  test('says a name and what the worker can run; every capability Ferretry knows is accepted', () => {
    expect(parseHello(hello({ capabilities: [...REMOTE_CAPABILITIES] }))).toEqual({
      ok: true,
      hello: { name: 'build box', capabilities: [...REMOTE_CAPABILITIES] },
    });
  });

  test('trims the name, and keeps only what it said', () => {
    expect(parseHello(hello({ name: '  mac mini  ' }))).toMatchObject({ ok: true, hello: { name: 'mac mini' } });
  });

  test('an unknown capability is refused with a sentence that names it and the ones that exist', () => {
    const parsed = parseHello(hello({ capabilities: ['android', 'toaster'] }));
    expect(parsed).toMatchObject({ ok: false });
    if (parsed.ok) return;
    expect(parsed.sentence).toContain('"toaster"');
    expect(parsed.sentence).toContain('android, ios, ipados, watchos, browser');
  });

  test('a repeated capability is refused', () => {
    const parsed = parseHello(hello({ capabilities: ['ios', 'ios'] }));
    expect(parsed).toEqual({ ok: false, sentence: 'This worker lists ios twice.' });
  });

  test.each([
    ['not JSON', 'hello there'],
    ['a list', '[]'],
    ['no capabilities', hello({ capabilities: [] })],
    ['capabilities that are not text', hello({ capabilities: [7] })],
    ['an empty name', hello({ name: '   ' })],
    ['a name with a control character', hello({ name: 'box\u0007' })],
    ['a name past its limit', hello({ name: 'x'.repeat(65) })],
    ['another protocol', hello({ protocol: 'ferretry-remotes/2' })],
    ['another message kind', hello({ t: 'welcome' })],
    ['a field it does not know', hello({ admin: true })],
  ])('%s is refused with one sentence and nothing is stored', (_name, text) => {
    const parsed = parseHello(text);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.sentence.length).toBeGreaterThan(10);
  });

  test('a hello larger than a hello can be is refused before it is parsed', () => {
    expect(parseHello(hello({ name: 'x'.repeat(HELLO_MAX_BYTES) }))).toEqual({
      ok: false,
      sentence: 'The hello is larger than a hello can be.',
    });
  });
});

describe('a worker hello that names itself with a device id', () => {
  test('is refused: a worker is the device id its session proved, never a name it says', () => {
    const parsed = parseHello(hello({ name: 'fy_device_id_AAAAAAAAAAAAAAAAAAAAAA' }));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.sentence).toContain('device id');
    expect(parseHello(hello({ name: '  fy_device_id_AAAAAAAAAAAAAAAAAAAAAA  ' })).ok).toBe(false);
  });

  test('a name that only looks a little like an id is an ordinary name', () => {
    expect(parseHello(hello({ name: 'fy_device_id_short' })).ok).toBe(true);
    expect(parseHello(hello({ name: 'my fy_device_id_AAAAAAAAAAAAAAAAAAAAAA box' })).ok).toBe(true);
  });
});

describe('the device id shape', () => {
  test.each([
    'fy_device_id_AAAAAAAAAAAAAAAAAAAAAA',
    'fy_device_id_a-_0aAAAAAAAAAAAAAAAAA',
    'fy_device_id_short',
    'fy_device_id_AAAAAAAAAAAAAAAAAAAAAAA',
    'fy_device_id_AAAAAAAAAAAAAAAAAAAAA!',
    ' fy_device_id_AAAAAAAAAAAAAAAAAAAAAA',
    'fy_device_id_AAAAAAAAAAAAAAAAAAAAAA\n',
    'w1',
  ])('agrees with Access’s PairedDeviceIdSchema on %j', text => {
    expect(isDeviceIdShaped(text)).toBe(PairedDeviceIdSchema.safeParse(text).success);
  });
});

describe('a worker hello with counts', () => {
  test('carries how many of what it offered', () => {
    expect(parseHello(hello({ capabilities: ['android', 'browser'], counts: { android: 3 } }))).toEqual({
      ok: true,
      hello: { name: 'build box', capabilities: ['android', 'browser'], counts: { android: 3 } },
    });
  });

  test('caps a count past the bound and says so, and a count at the bound says nothing', () => {
    expect(parseHello(hello({ capabilities: ['android'], counts: { android: 65 } }))).toEqual({
      ok: true,
      hello: { name: 'build box', capabilities: ['android'], counts: { android: 64 } },
      notes: ['This worker said 65 for android; Ferretry lists at most 64, so it shows 64.'],
    });
    expect(parseHello(hello({ capabilities: ['android'], counts: { android: 64 } }))).toEqual({
      ok: true,
      hello: { name: 'build box', capabilities: ['android'], counts: { android: 64 } },
    });
  });

  test.each([
    ['a count for something it did not offer', { counts: { ios: 1 } }],
    ['a count of nothing', { counts: { android: 0 } }],
    ['a fractional count', { counts: { android: 1.5 } }],
    ['a count no machine has', { counts: { android: 1_000_001 } }],
    ['a count that is not a number', { counts: { android: '3' } }],
  ])('refuses %s with one sentence', (_name, over) => {
    const parsed = parseHello(hello(over));
    expect(parsed.ok).toBe(false);
  });
});

describe('a hello that offers commands', () => {
  const offer = { user: 'deploy', reaches: 'office network', can: ['run'] };

  test('says the user and the owner’s line; what it can is read loosely, so a newer worker is still welcome', () => {
    expect(
      parseHello(hello({ capabilities: ['android', 'terminal'], commands: { ...offer, can: ['run', 'pty'] } })),
    ).toEqual({
      ok: true,
      hello: { name: 'build box', capabilities: ['android'], commands: { ...offer, can: ['run', 'pty'] } },
    });
    expect(parseHello(hello({ capabilities: ['terminal'], commands: offer }))).toMatchObject({
      ok: true,
      hello: { capabilities: [] },
    });
  });

  test('without them it reads as before', () => {
    const parsed = parseHello(hello());
    expect(parsed.ok && 'commands' in parsed.hello).toBe(false);
  });

  test.each([
    ['no user', { ...offer, user: '' }],
    ['a line past its bound', { ...offer, reaches: 'x'.repeat(161) }],
    ['not an object', 'run'],
    ['only the name of the offer', undefined],
  ])('%s is refused', (_name, commands) => {
    expect(parseHello(hello({ capabilities: ['terminal'], commands })).ok).toBe(false);
  });

  test('what goes with commands and not the offer itself, or the offer twice, is refused', () => {
    expect(parseHello(hello({ commands: offer })).ok).toBe(false);
    expect(parseHello(hello({ capabilities: ['terminal', 'terminal'], commands: offer })).ok).toBe(false);
  });
});
