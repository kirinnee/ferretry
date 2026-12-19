import { describe, expect, test } from 'bun:test';
import { HELLO_MAX_BYTES, parseHello, REMOTE_CAPABILITIES, REMOTES_PROTOCOL } from '../../contract/index.ts';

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
    expect(parsed.sentence).toContain('android, ios, watchos, browser, proxy');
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
