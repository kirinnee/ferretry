import { describe, expect, test } from 'bun:test';
import { MAX_COMMAND_BYTES, scanPushCommands } from '../../cli/push-commands.ts';

const OLD = '0'.repeat(40);
const NEW = 'a'.repeat(40);
const PROTECT = new Set(['refs/heads/main']);
const enc = new TextEncoder();

/** One pkt-line: four hex digits of length (counting themselves), then the payload. */
const pkt = (payload: string): string => (payload.length + 4).toString(16).padStart(4, '0') + payload;
const FLUSH = '0000';
const command = (ref: string, caps = true, old = OLD, next = NEW): string =>
  pkt(`${old} ${next} ${ref}${caps ? '\0report-status side-band-64k agent=git/2.50' : ''}`);
const bytes = (...parts: string[]): Uint8Array => enc.encode(parts.join(''));
const PACK = 'PACK\0\0\0\u0002';

describe('what a push is about to change, read from the first thing git sends', () => {
  test('a list that names no protected ref is clear, and says where the list ends so the pack is never read', () => {
    const list = [command('refs/heads/feature'), command('refs/heads/other', false), FLUSH].join('');
    expect(scanPushCommands(bytes(list, PACK), PROTECT)).toEqual({ kind: 'clear', bytes: list.length });
    expect(scanPushCommands(bytes(list), PROTECT)).toEqual({ kind: 'clear', bytes: list.length });
  });

  test('a list that names a protected ref is refused with that ref, wherever in the list it is, new, updated or deleted', () => {
    for (const line of [
      command('refs/heads/main'),
      command('refs/heads/main', false, NEW, OLD),
      command('refs/heads/main', true, OLD, '0'.repeat(40)),
    ]) {
      expect(scanPushCommands(bytes(command('refs/heads/feature'), line, FLUSH), PROTECT)).toMatchObject({
        kind: 'refused',
        change: { ref: 'refs/heads/main' },
      });
    }
    // The ref is decided from its own line, before the rest of the list has arrived.
    expect(scanPushCommands(bytes(command('refs/heads/main')), PROTECT)).toEqual({
      kind: 'refused',
      change: { ref: 'refs/heads/main', from: OLD, to: NEW },
    });
  });

  test('while the default is unknown, only commands that CREATE a ref pass; an update or a delete is refused as existing', () => {
    const create = command('refs/heads/new');
    expect(scanPushCommands(bytes(create, command('refs/tags/v1', false), FLUSH), new Set(), true)).toEqual({
      kind: 'clear',
      bytes: (create + command('refs/tags/v1', false) + FLUSH).length,
    });
    for (const line of [command('refs/heads/old', true, NEW, NEW), command('refs/heads/old', false, NEW, OLD)])
      expect(scanPushCommands(bytes(create, line, FLUSH), new Set(), true)).toEqual({
        kind: 'refused',
        ref: 'refs/heads/old',
        existing: true,
      });
    // Without the rule an update is an ordinary command; shallow lines name no ref either way.
    expect(scanPushCommands(bytes(command('refs/heads/old', true, NEW, NEW), FLUSH), new Set()).kind).toBe('clear');
    expect(scanPushCommands(bytes(pkt(`shallow ${NEW}`), create, FLUSH), new Set(), true).kind).toBe('clear');
  });

  test('a protected ref wins over the create-only rule, and an unreadable list is still a refusal', () => {
    expect(scanPushCommands(bytes(command('refs/heads/main'), FLUSH), PROTECT, true)).toEqual({
      kind: 'refused',
      change: { ref: 'refs/heads/main', from: OLD, to: NEW },
    });
    expect(scanPushCommands(bytes('zzzz'), new Set(), true)).toEqual({ kind: 'refused' });
  });

  test('only the exact ref is protected: a branch that merely contains the name, a tag and another case are not', () => {
    for (const ref of ['refs/heads/main2', 'refs/heads/feature/main', 'refs/tags/main', 'refs/heads/Main'])
      expect(scanPushCommands(bytes(command(ref), FLUSH), PROTECT).kind).toBe('clear');
  });

  test('a push from a shallow clone sends its shallow lines first; they name no ref', () => {
    const list = [pkt(`shallow ${NEW}`), command('refs/heads/feature'), FLUSH].join('');
    expect(scanPushCommands(bytes(list), PROTECT)).toEqual({ kind: 'clear', bytes: list.length });
    expect(scanPushCommands(bytes(pkt(`shallow ${NEW}\n`), command('refs/heads/main'), FLUSH), PROTECT)).toMatchObject({
      kind: 'refused',
      change: { ref: 'refs/heads/main' },
    });
  });

  test('a push of SHA-256 object ids is read the same way', () => {
    const wide = (ref: string) => pkt(`${'0'.repeat(64)} ${'b'.repeat(64)} ${ref}\0report-status`);
    expect(scanPushCommands(bytes(wide('refs/heads/feature'), FLUSH), PROTECT).kind).toBe('clear');
    expect(scanPushCommands(bytes(wide('refs/heads/main'), FLUSH), PROTECT)).toMatchObject({ kind: 'refused' });
  });

  test('an empty list (nothing to push) is clear', () => {
    expect(scanPushCommands(bytes(FLUSH), PROTECT)).toEqual({ kind: 'clear', bytes: 4 });
  });

  test('an incomplete list asks for more, in any cut: inside a length, a line, or before the flush', () => {
    const whole = bytes(command('refs/heads/feature'), FLUSH);
    for (let cut = 0; cut < whole.length; cut += 1)
      expect(scanPushCommands(whole.subarray(0, cut), PROTECT)).toEqual({ kind: 'more' });
    expect(scanPushCommands(whole, PROTECT).kind).toBe('clear');
  });

  test('anything it does not understand is a refusal, never a pass', () => {
    for (const odd of [
      // a length that is not hex, a delimiter, a response end, and a length shorter than its own header
      'zzzz',
      '0001',
      '0002',
      '0003',
      // a signed push: its commands are inside a certificate this does not read
      pkt('push-cert\0report-status'),
      // not a command: no new id, a short id, upper-case ids, an extra word, no ref
      pkt(`${OLD}`),
      pkt(`${OLD} ${NEW}`),
      pkt('abc def refs/heads/feature'),
      pkt(`${OLD} ${NEW.toUpperCase()} refs/heads/feature`),
      pkt(`${OLD} ${NEW} refs/heads/a b`),
      pkt('shallow nonsense'),
      pkt('hello'),
    ])
      expect(scanPushCommands(bytes(odd, FLUSH), PROTECT)).toEqual({ kind: 'refused' });
  });

  test('a list that never ends is refused once it is as big as the helper will hold', () => {
    const huge = new Uint8Array(MAX_COMMAND_BYTES);
    huge.fill('a'.charCodeAt(0));
    expect(scanPushCommands(huge, PROTECT)).toEqual({ kind: 'refused' });
    // A line that claims the most a length can say is read as one line, and what it holds is not a command.
    expect(scanPushCommands(bytes(`ffff${'a'.repeat(MAX_COMMAND_BYTES)}`), PROTECT)).toEqual({ kind: 'refused' });
    expect(scanPushCommands(bytes('ffff', 'a'.repeat(100)), PROTECT)).toEqual({ kind: 'more' });
  });
});

test.each([40, 64])(
  'create-only: a command with both ids zero (%i digits) is a delete to git, so it is refused',
  digits => {
    const zero = '0'.repeat(digits);
    const scan = scanPushCommands(bytes(`${command('refs/heads/main', true, zero, zero)}0000`), new Set(), true);
    expect(scan).toEqual({ kind: 'refused', ref: 'refs/heads/main', existing: true });
    const created = scanPushCommands(
      bytes(`${command('refs/heads/new', true, zero, 'a'.repeat(digits))}0000`),
      new Set(),
      true,
    );
    expect(created.kind).toBe('clear');
  },
);
