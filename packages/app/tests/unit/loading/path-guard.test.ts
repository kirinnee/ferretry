import { describe, expect, test } from 'bun:test';
import { isFetchedMethod, isOwnEvent, ownPath, ownQuery } from '../../../src/loading/path-guard.ts';

describe('ownPath', () => {
  test("only paths under the plugin's own /v1/<id>/ prefix pass", () => {
    expect(ownPath('hello', '/v1/hello/time')).toBe('/v1/hello/time');
    expect(ownPath('hello', '/v1/hello/a/b-c_d.e')).toBe('/v1/hello/a/b-c_d.e');
    for (const bad of [
      '/v1/other/time',
      '/v1/hello',
      '/v1/hello/',
      '/v1/hellox/time',
      '/v1/plugins/added/hello/approve',
      '/v1/hello/../plugins/list',
      '/v1/hello/./x',
      '/v1/hello/%2e%2e/x',
      '/v1/hello/%2E%2e/x',
      '/v1/hello/a%2fb',
      '/v1/hello/a%5cb',
      '/v1/hello/a\\b',
      '/v1/hello//x',
      '/v1/hello/a?x=1',
      '/v1/hello/a#x',
      'https://evil.example/v1/hello/x',
      `/v1/hello/${'a'.repeat(600)}`,
    ])
      expect(ownPath('hello', bad)).toBeUndefined();
    expect(ownPath('hello', 5)).toBeUndefined();
    expect(ownPath('Hello', '/v1/Hello/x')).toBeUndefined();
    expect(ownPath('../x', '/v1/../x/y')).toBeUndefined();
  });
});

describe('the rest of the guard', () => {
  test('methods, queries and events', () => {
    expect(isFetchedMethod('GET')).toBe(true);
    expect(isFetchedMethod('TRACE')).toBe(false);
    expect(isFetchedMethod(1)).toBe(false);
    expect(ownQuery({ a: 'b' })).toEqual({ a: 'b' });
    expect(ownQuery({ a: 1 })).toBeUndefined();
    expect(ownQuery([])).toBeUndefined();
    expect(ownQuery(null)).toBeUndefined();
    expect(ownQuery(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, 'v'])))).toBeUndefined();
    expect(ownQuery({ a: 'x'.repeat(3000) })).toBeUndefined();
    expect(isOwnEvent('hello', 'hello.tick')).toBe(true);
    expect(isOwnEvent('hello', 'hello.')).toBe(false);
    expect(isOwnEvent('hello', 'board.changed')).toBe(false);
    expect(isOwnEvent('hello', 7)).toBe(false);
  });
});
