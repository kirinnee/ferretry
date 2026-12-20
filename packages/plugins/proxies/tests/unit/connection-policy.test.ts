import { expect, test } from 'bun:test';
import { proxyFailureDecision } from '../../contract/index.ts';

test('only a proxy failure can go direct; a destination refusal is preserved under either setting', () => {
  expect(proxyFailureDecision('direct', { why: 'unreachable', refusedTarget: false })).toEqual({ kind: 'direct' });
  expect(proxyFailureDecision('stop', { why: 'auth refused', refusedTarget: false })).toEqual({
    kind: 'refuse',
    why: 'auth refused, and onDown is stop, so nothing leaves this machine',
  });
  for (const onDown of ['direct', 'stop'] as const)
    expect(proxyFailureDecision(onDown, { why: 'destination refused', refusedTarget: true })).toEqual({
      kind: 'refuse',
      why: 'destination refused, so this request is not sent around it',
    });
});
