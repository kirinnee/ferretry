import { describe, expect, it } from 'bun:test';
import type { FerretId } from '../../../../contract/index.ts';
import {
  changeOf,
  controlId,
  controlsOf,
  dependsOnModel,
  requestMark,
  wordsOf,
} from '../../../../daemon/lib/ferret-settings/plan.ts';

const SELF = 'f1' as FerretId;
const BY = { combine: true, caller: SELF } as const;
const SPLIT = { combine: false, caller: SELF } as const;

describe('controlsOf', () => {
  it('a model with an effort is one picker drive where the harness takes both together', () => {
    expect(controlsOf({ model: 'haiku', effort: 'low' }, 'r', BY)).toEqual([
      { request: { action: 'model', model: 'haiku', effort: 'low' }, requestId: 'r:0', caller: SELF },
    ]);
  });
  it('where the harness takes them one at a time the model goes first, then the effort, as two controls', () => {
    expect(controlsOf({ model: 'haiku', effort: 'low' }, 'r', SPLIT)).toEqual([
      { request: { action: 'model', model: 'haiku' }, requestId: 'r:0', caller: SELF },
      { request: { action: 'effort', effort: 'low' }, requestId: 'r:1', caller: SELF },
    ]);
  });
  it('a model alone names no effort', () => {
    expect(controlsOf({ model: 'haiku' }, 'r', BY)).toEqual([
      { request: { action: 'model', model: 'haiku' }, requestId: 'r:0', caller: SELF },
    ]);
  });
  it('an effort alone is the effort control', () => {
    expect(controlsOf({ effort: 'high' }, 'r', BY)).toEqual([
      { request: { action: 'effort', effort: 'high' }, requestId: 'r:0', caller: SELF },
    ]);
  });
  it('a person is no caller', () => {
    expect(controlsOf({ effort: 'low' }, 'r', { combine: true, caller: undefined })).toEqual([
      { request: { action: 'effort', effort: 'low' }, requestId: 'r:0', caller: undefined },
    ]);
  });
});

describe('control ids', () => {
  it('a control is known by its request id and its place in the request', () => {
    expect(controlId('r', 2)).toBe('r:2');
    expect(controlsOf({ model: 'haiku', effort: 'low' }, 'r', SPLIT).map(control => control.requestId)).toEqual([
      'r:0',
      'r:1',
    ]);
  });
  it('the request is marked by its first control, which every request that did anything typed first', () => {
    expect(requestMark('r')).toBe('r:0');
  });
});

describe('dependsOnModel', () => {
  it('an effort is read against the model then in force; a model is not', () => {
    const [model, effort] = controlsOf({ model: 'haiku', effort: 'low' }, 'a', SPLIT);
    expect([model, effort].map(control => dependsOnModel(control!))).toEqual([false, true]);
  });
});

describe('changeOf and wordsOf', () => {
  it('reads the change back out of the controls', () => {
    const controls = [
      ...controlsOf({ model: 'haiku', effort: 'low' }, 'a', BY),
      ...controlsOf({ effort: 'high' }, 'b', BY),
    ];
    expect(changeOf(controls)).toEqual({ model: 'haiku', effort: 'high' });
  });
  it('reads a split model and effort back as one change', () => {
    expect(changeOf(controlsOf({ model: 'haiku', effort: 'low' }, 'a', SPLIT))).toEqual({
      model: 'haiku',
      effort: 'low',
    });
  });
  it('a model without an effort carries none', () => {
    expect(changeOf(controlsOf({ model: 'haiku' }, 'a', BY))).toEqual({ model: 'haiku' });
  });
  it('says every part', () => {
    expect(wordsOf({ model: 'haiku', effort: 'low' })).toBe('model haiku, effort low');
    expect(wordsOf({ effort: 'high' })).toBe('effort high');
  });
});
