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

  test('should keep methods stable for each receiver', () => {
    const shared = function (this: { name: string }) {
      return this.name;
    };
    const port = livePort({ first: { name: 'a', shared }, second: { name: 'b', shared } }, alive);
    expect(port.first.shared).toBe(port.first.shared);
    expect(port.first.shared).not.toBe(port.second.shared);
    expect(port.first.shared()).toBe('a');
    expect(port.second.shared()).toBe('b');
  });

  test('should reflect array length and support borrowed slice', () => {
    const port = livePort({ list: ['a', 'b'] }, alive);
    expect(Object.getOwnPropertyDescriptor(port.list, 'length')?.value).toBe(2);
    expect(Array.prototype.slice.call(port.list)).toEqual(['a', 'b']);
  });

  test('should keep custom prototypes and descriptor values behind the capability', () => {
    class Menu {
      label = { text: 'original' };
    }
    const source = new Menu();
    let owner = true;
    const port = livePort(source, () => {
      if (!owner) throw new Error('owner is gone');
    });
    const prototype = Object.getPrototypeOf(port);
    const label = Object.getOwnPropertyDescriptor(port, 'label')?.value;
    expect(prototype).not.toBe(Menu.prototype);
    expect(() => Reflect.construct(prototype.constructor, [])).toThrow(TypeError);
    expect(label).not.toBe(source.label);
    expect(label.text).toBe('original');
    expect(Reflect.set(prototype, 'changed', true)).toBe(false);
    expect(Reflect.get(Menu.prototype, 'changed')).toBeUndefined();
    owner = false;
    expect(() => Object.getPrototypeOf(port)).toThrow('owner is gone');
    expect(() => Reflect.ownKeys(port)).toThrow('owner is gone');
    expect(() => Object.getOwnPropertyDescriptor(port, 'label')).toThrow('owner is gone');
    expect(() => label.text).toThrow('owner is gone');
    expect(() => prototype.constructor).toThrow('owner is gone');
  });

  test('should guard descriptor accessors and their returned objects after revocation', () => {
    const value = { text: 'original' };
    let owner = true;
    const port = livePort(
      {
        get label() {
          return value;
        },
      },
      () => {
        if (!owner) throw new Error('owner is gone');
      },
    );
    const getter = Object.getOwnPropertyDescriptor(port, 'label')?.get;
    const label = getter?.call(port);
    expect(label).not.toBe(value);
    expect(label.text).toBe('original');
    owner = false;
    expect(() => getter?.call(port)).toThrow('owner is gone');
    expect(() => label.text).toThrow('owner is gone');
  });

  test('should check every reflective read after revocation, including array length', () => {
    let owner = true;
    const port = livePort({ list: ['a'], method() {} }, () => {
      if (!owner) throw new Error('owner is gone');
    });
    const list = port.list;
    const method = port.method;
    owner = false;
    for (const value of [port, list, method]) {
      expect(() => Object.getPrototypeOf(value)).toThrow('owner is gone');
      expect(() => Reflect.ownKeys(value)).toThrow('owner is gone');
      expect(() => Object.getOwnPropertyDescriptor(value, 'length')).toThrow('owner is gone');
    }
  });

  test('should wrap fixed descriptor values and methods without binding them to another receiver', () => {
    const shared = function (this: { name: string }) {
      return this.name;
    };
    const source = { first: { name: 'a', shared }, second: { name: 'b', shared }, fixed: { label: 'fixed' } };
    Object.freeze(source);
    const port = livePort(source, alive);
    const first = Object.getOwnPropertyDescriptor(port.first, 'shared')?.value;
    const second = Object.getOwnPropertyDescriptor(port.second, 'shared')?.value;
    expect(first).toBe(port.first.shared);
    expect(first()).toBe('a');
    expect(second()).toBe('b');
    expect(Object.getOwnPropertyDescriptor(port, 'fixed')?.value).toBe(port.fixed);
    expect(port.fixed).not.toBe(source.fixed);
    expect(port.fixed.label).toBe('fixed');
  });

  test('should reject writes without changing the provider and guard mutation after revocation', () => {
    let owner = true;
    const source = { value: 1 };
    const port = livePort(source, () => {
      if (!owner) throw new Error('owner is gone');
    });
    expect(Reflect.set(port, 'value', 2)).toBe(false);
    expect(Reflect.defineProperty(port, 'value', { value: 2 })).toBe(false);
    expect(Reflect.deleteProperty(port, 'value')).toBe(false);
    expect(Reflect.setPrototypeOf(port, null)).toBe(false);
    expect(Reflect.preventExtensions(port)).toBe(false);
    expect(source.value).toBe(1);
    owner = false;
    for (const operation of [
      () => Reflect.set(port, 'value', 2),
      () => Reflect.defineProperty(port, 'value', { value: 2 }),
      () => Reflect.deleteProperty(port, 'value'),
      () => Reflect.setPrototypeOf(port, null),
      () => Reflect.preventExtensions(port),
      () => Reflect.isExtensible(port),
    ])
      expect(operation).toThrow('owner is gone');
  });
});
