import { describe, expect, it } from 'bun:test';
import type { BrowserInputEvent } from '../../../contract/wire/browser.ts';
import { joinedInput, type WaitingInput } from '../../../daemon/stream/joined-input.ts';

const said = (
  input: Record<string, unknown>,
  page = 'p1',
  layout: WaitingInput['layout'] = { width: 390, height: 700 },
): WaitingInput => ({
  input: { kind: 'mouse', x: 10, y: 20, ...input } as BrowserInputEvent,
  page,
  layout,
  document: 7,
});
const wheel = (deltaY: number, more: Record<string, unknown> = {}) => said({ type: 'mouseWheel', deltaY, ...more });
const move = (x: number, more: Record<string, unknown> = {}) => said({ type: 'mouseMoved', x, ...more });

describe('what is joined to the input that waits', () => {
  it('is a scroll at the same place: the two ways add up, so no part of it is lost', () => {
    expect(joinedInput(wheel(12, { deltaX: 1 }), wheel(-30))).toEqual({
      kind: 'mouse',
      type: 'mouseWheel',
      x: 10,
      y: 20,
      deltaX: 1,
      deltaY: -18,
    });
  });

  it('is a move with no button down: the newer place counts', () => {
    expect(joinedInput(move(10), move(90))).toMatchObject({ x: 90 });
  });

  it('is nothing else: not at another place, on another page, over another picture, with another key held', () => {
    const [w, input] = [wheel(12), wheel(12).input as unknown as Record<string, unknown>];
    const apart = [
      wheel(12, { x: 11 }),
      wheel(12, { y: 21 }),
      wheel(12, { modifiers: 2 }),
      said(input, 'p2'),
      said(input, 'p1', { width: 391, height: 700 }),
      said(input, 'p1', { width: 390, height: 701 }),
      { ...w, layout: undefined },
      { ...w, document: 8 },
      { ...w, document: undefined },
      move(10),
    ];
    for (const other of apart) expect(joinedInput(w, other)).toBeUndefined();
  });

  it('is never one that presses, drags or types', () => {
    const press = said({ type: 'mousePressed', buttons: 1 });
    const key = said({ kind: 'key', type: 'keyDown', key: 'a' });
    const text = said({ kind: 'insertText', text: 'a' });
    const drag = move(10, { buttons: 1 });
    const release = said({ type: 'mouseReleased', buttons: 0 });
    for (const one of [press, key, text, drag, release]) expect(joinedInput(one, one)).toBeUndefined();
    expect(joinedInput(move(10), drag)).toBeUndefined();
  });
});
