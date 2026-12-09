import { describe, expect, test } from 'bun:test';
import { StreamStartSchema } from '../../../contract/index.ts';

/** V-6a: `dictate` is one more v1 start. It carries nothing: no ferret, no pause style, no reply voice. */
describe('the dictate start record (V-6a)', () => {
  test('a bare dictate start parses', () => {
    const start = StreamStartSchema.parse({ t: 'start', v: 1, purpose: 'dictate' });
    expect(start.purpose).toBe('dictate');
  });

  test.each([
    ['a pause style', { style: 'quick' }],
    ['the reply voice', { reply: 'machine' }],
    ['a ferret', { ferretId: 'fer-1' }],
    ['a session', { session: 'abcdefgh12' }],
  ])('a dictate start with %s is not one the stream defines', (_name, extra) => {
    expect(StreamStartSchema.safeParse({ t: 'start', v: 1, purpose: 'dictate', ...extra }).success).toBe(false);
  });

  test('test and chat starts are as they were', () => {
    expect(StreamStartSchema.safeParse({ t: 'start', v: 1, purpose: 'test', style: 'quick' }).success).toBe(true);
    expect(StreamStartSchema.safeParse({ t: 'start', v: 1, purpose: 'chat', ferretId: 'f' }).success).toBe(true);
    expect(StreamStartSchema.safeParse({ t: 'start', v: 2, purpose: 'dictate' }).success).toBe(false);
  });
});
