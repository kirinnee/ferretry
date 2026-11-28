/**
 * A live port is a cached provider that is checked again at every access. Whatever it hands out must still READ like what the
 * owner gave: a consumer that asks `'harness' in value`, `Array.isArray(value)` or the prototype (a schema parser does all
 * three) gets the owner's answer, not the answer of an empty stand-in. (Sweep S-1: a fresh machine's runtimes list was
 * refused because zod saw every field of a provided kit as missing.)
 */
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { livePort } from '../../../host/live-port.ts';

const alive = (): void => {};

describe('livePort reads like the owner’s value', () => {
  test('should answer `in` for the owner’s own fields (and not for others)', () => {
    const port = livePort({ kit: { harness: 'claude', env: { A: '1' } } }, alive);

    expect('kit' in port).toBe(true);
    expect('harness' in port.kit).toBe(true);
    expect('env' in port.kit).toBe(true);
    expect('nothing' in port.kit).toBe(false);
  });

  test('should let a schema parse a nested provided object, arrays included', () => {
    const Component = z.strictObject({
      harness: z.string(),
      document: z.record(z.string(), z.unknown()).optional(),
      flags: z.array(z.string()).optional(),
    });
    const port = livePort(
      { comfort: { harness: 'claude', document: { cleanupPeriodDays: 90 }, flags: ['--a', '--b'] } },
      alive,
    );

    expect(Component.safeParse(port.comfort).success).toBe(true);
  });

  test('should keep an array an array and an object a plain object', () => {
    const port = livePort({ list: ['a', 'b'], plain: { a: 1 } }, alive);

    expect(Array.isArray(port.list)).toBe(true);
    expect([...port.list]).toEqual(['a', 'b']);
    expect(Object.getPrototypeOf(port.plain)).toBe(Object.prototype);
    expect(JSON.stringify(port)).toBe('{"list":["a","b"],"plain":{"a":1}}');
  });

  test('should iterate each array as itself, though every array shares one iterator function', () => {
    const port = livePort({ first: ['a', 'b'], second: [], third: ['c'] }, alive);

    expect([...port.first]).toEqual(['a', 'b']);
    expect([...port.second]).toEqual([]);
    expect([...port.third]).toEqual(['c']);
    expect(port.first.map(item => item.toUpperCase())).toEqual(['A', 'B']);
    expect(port.second.filter(() => true)).toEqual([]);
  });

  test('should still check the owner on `in`', () => {
    let owner = true;
    const port = livePort({ kit: { harness: 'claude' } }, () => {
      if (!owner) throw new Error('owner is gone');
    });
    const kit = port.kit;
    owner = false;

    expect(() => 'harness' in kit).toThrow('owner is gone');
  });
});
