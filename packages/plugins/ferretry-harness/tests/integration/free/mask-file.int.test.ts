import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { maskFile } from '../../../agent/modes/free/adapters/mask-file.ts';
import { createMasker } from '../../../agent/tools/mask.ts';
import { cleanScratch, scratch } from '../../support/free/tmp.ts';

cleanScratch();

const KEY = 'sk-live-0123456789abcdef';
const mask = createMasker({ shellEnv: { PROVIDER_API_KEY: KEY } });

describe('a command output file is masked in place', () => {
  test('every value is replaced, also one split by the read chunk boundary, and no temp file is left', () => {
    const path = join(scratch(), 'out.txt');
    const before = 'a'.repeat((1 << 20) - 10);
    writeFileSync(path, `${before}${KEY} and ${KEY}\n`);
    maskFile(path, mask);
    expect(readFileSync(path, 'utf8')).toBe(`${before}[redacted:PROVIDER_API_KEY] and [redacted:PROVIDER_API_KEY]\n`);
    expect(existsSync(`${path}.masked`)).toBe(false);
  });

  test('a multi-byte character cut by a chunk boundary survives', () => {
    const path = join(scratch(), 'out.txt');
    const text = `${'é'.repeat((1 << 19) + 3)}${KEY}`;
    writeFileSync(path, text);
    maskFile(path, mask);
    expect(readFileSync(path, 'utf8')).toBe(`${'é'.repeat((1 << 19) + 3)}[redacted:PROVIDER_API_KEY]`);
  });

  test('a file with nothing to hide is left byte for byte, invalid UTF-8 included', () => {
    const path = join(scratch(), 'out.bin');
    const bytes = Buffer.from([0x68, 0xff, 0xfe, 0x69, 0x0a]);
    writeFileSync(path, bytes);
    maskFile(path, mask);
    expect(readFileSync(path).equals(bytes)).toBe(true);
    expect(existsSync(`${path}.masked`)).toBe(false);
  });

  test('an empty file stays empty', () => {
    const path = join(scratch(), 'empty.txt');
    writeFileSync(path, '');
    maskFile(path, mask);
    expect(readFileSync(path, 'utf8')).toBe('');
  });

  test('only the bytes there when it was opened are read: a file that never ends cannot keep the loop going', () => {
    const path = join(scratch(), 'endless');
    symlinkSync('/dev/zero', path);
    maskFile(path, mask);
    expect(existsSync(`${path}.masked`)).toBe(false);
  });
});
