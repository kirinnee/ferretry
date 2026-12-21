import { describe, expect, it } from 'bun:test';
import { changeOf, controlsOf, foldControl, wordsOf } from '../../../../daemon/lib/ferret-settings/plan.ts';

describe('controlsOf', () => {
  it('a model with an effort is one picker drive; fast mode follows it', () => {
    expect(controlsOf({ model: 'haiku', effort: 'low', fast: true }, 'r')).toEqual([
      { request: { action: 'model', model: 'haiku', effort: 'low' }, requestId: 'r:0' },
      { request: { action: 'fast', fast: true }, requestId: 'r:1' },
    ]);
  });
  it('a model alone names no effort', () => {
    expect(controlsOf({ model: 'haiku' }, 'r')).toEqual([
      { request: { action: 'model', model: 'haiku' }, requestId: 'r:0' },
    ]);
  });
  it('an effort alone is the effort control', () => {
    expect(controlsOf({ effort: 'high' }, 'r')).toEqual([
      { request: { action: 'effort', effort: 'high' }, requestId: 'r:0' },
    ]);
  });
  it('fast off is a control too', () => {
    expect(controlsOf({ fast: false }, 'r')).toEqual([{ request: { action: 'fast', fast: false }, requestId: 'r:0' }]);
  });
});

describe('foldControl', () => {
  const haiku = controlsOf({ model: 'haiku' }, 'a')[0]!;
  const sonnet = controlsOf({ model: 'sonnet' }, 'b')[0]!;
  const fast = controlsOf({ fast: true }, 'c')[0]!;
  it('the same kind replaces the older one where it stood', () => {
    expect(foldControl([haiku, fast], sonnet)).toEqual([sonnet, fast]);
  });
  it('another kind is added after', () => {
    expect(foldControl([haiku], fast)).toEqual([haiku, fast]);
  });
});

describe('changeOf and wordsOf', () => {
  it('reads the change back out of the controls', () => {
    const controls = [
      ...controlsOf({ model: 'haiku', effort: 'low' }, 'a'),
      ...controlsOf({ effort: 'high' }, 'b'),
      ...controlsOf({ fast: false }, 'c'),
    ];
    expect(changeOf(controls)).toEqual({ model: 'haiku', effort: 'high', fast: false });
  });
  it('a model without an effort carries none', () => {
    expect(changeOf(controlsOf({ model: 'haiku' }, 'a'))).toEqual({ model: 'haiku' });
  });
  it('says every part, and fast as on or off', () => {
    expect(wordsOf({ model: 'haiku', effort: 'low', fast: true })).toBe('model haiku, effort low, fast on');
    expect(wordsOf({ fast: false })).toBe('fast off');
  });
});
