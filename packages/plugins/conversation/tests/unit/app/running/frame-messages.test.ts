import { expect, it } from 'bun:test';
import { FY_RENDER_SANDBOX_LIMITS as LIMITS } from '@ferretry/app/fy-render';
import { readFrameMessage } from '../../../../app/running/frame-messages.ts';

it('reads the five things a frame may say', () => {
  expect(readFrameMessage({ kind: 'shell-ready' })).toEqual({ kind: 'shell-ready' });
  expect(readFrameMessage({ kind: 'beat' })).toEqual({ kind: 'beat' });
  expect(readFrameMessage({ kind: 'rendered', width: 10, height: 20 })).toEqual({ kind: 'rendered' });
  expect(readFrameMessage({ kind: 'height', height: 20 })).toEqual({ kind: 'height', height: 20 });
  expect(readFrameMessage({ kind: 'error', message: 'x', class: 'render' })).toEqual({ kind: 'error', message: 'x' });
});

it('anything else is nothing: another shape, a key more, a value out of bounds', () => {
  for (const said of [
    null,
    'beat',
    ['beat'],
    {},
    { kind: 'escape' },
    { kind: 'beat', more: 1 },
    { kind: 'shell-ready', height: 1 },
    { kind: 'rendered', width: 10 },
    { kind: 'height', height: 0 },
    { kind: 'height', height: 1.5 },
    { kind: 'height', height: Number.POSITIVE_INFINITY },
    { kind: 'height', height: 16_385 },
    { kind: 'height', height: '20' },
    { kind: 'error', message: 'x' },
    { kind: 'error', message: 'x'.repeat(LIMITS.messageCharacters + 1), class: 'render' },
  ])
    expect(readFrameMessage(said)).toBeNull();
});
