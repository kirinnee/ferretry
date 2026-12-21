import { describe, expect, it } from 'bun:test';
import type { FerretId } from '../../../../contract/index.ts';
import {
  bundleRefusal,
  changeOf,
  controlsOf,
  dependsOnModel,
  foldControl,
  heldNotice,
  heldSpend,
  wordsOf,
} from '../../../../daemon/lib/ferret-settings/plan.ts';

const SELF = 'f1' as FerretId;
const BY = { combine: true, caller: SELF } as const;
const SPLIT = { combine: false, caller: SELF } as const;

describe('controlsOf', () => {
  it('a model with an effort is one picker drive where the harness takes both together; fast mode follows it', () => {
    expect(controlsOf({ model: 'haiku', effort: 'low', fast: true }, 'r', BY)).toEqual([
      { request: { action: 'model', model: 'haiku', effort: 'low' }, requestId: 'r:0', caller: SELF },
      { request: { action: 'fast', fast: true }, requestId: 'r:1', caller: SELF },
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
  it('fast off is a control too, and a person is no caller', () => {
    expect(controlsOf({ fast: false }, 'r', { combine: true, caller: undefined })).toEqual([
      { request: { action: 'fast', fast: false }, requestId: 'r:0', caller: undefined },
    ]);
  });
});

describe('dependsOnModel', () => {
  it('an effort and a fast switch are read against the model then in force; a model is not', () => {
    const [model, effort, fast] = [
      ...controlsOf({ model: 'haiku', effort: 'low' }, 'a', SPLIT),
      ...controlsOf({ fast: false }, 'b', SPLIT),
    ];
    expect([model, effort, fast].map(control => dependsOnModel(control!))).toEqual([false, true, true]);
  });
});

describe('bundleRefusal', () => {
  it('a model and fast mode in one request are refused up front, saying what to do', () => {
    expect(bundleRefusal({ model: 'haiku', fast: false })).toBe(
      'change the model first, then fast mode in a second request: fast mode is checked against the model then in force',
    );
  });
  it('anything else is fine', () => {
    expect(bundleRefusal({ model: 'haiku', effort: 'low' })).toBeUndefined();
    expect(bundleRefusal({ effort: 'low', fast: true })).toBeUndefined();
    expect(bundleRefusal({ fast: true })).toBeUndefined();
  });
});

describe('heldSpend', () => {
  it('a ferret turning fast mode ON is held; the rest of its change goes ahead', () => {
    expect(heldSpend({ effort: 'low', fast: true }, SELF)).toEqual({ change: { effort: 'low' }, held: { fast: true } });
    expect(heldSpend({ fast: true }, SELF)).toEqual({ change: {}, held: { fast: true } });
  });
  it('fast mode OFF is never held, nor anything a person asks', () => {
    expect(heldSpend({ fast: false }, SELF)).toEqual({ change: { fast: false } });
    expect(heldSpend({ fast: true }, undefined)).toEqual({ change: { fast: true } });
    expect(heldSpend({ model: 'haiku' }, SELF)).toEqual({ change: { model: 'haiku' } });
  });
});

describe('foldControl', () => {
  const haiku = controlsOf({ model: 'haiku' }, 'a', BY)[0]!;
  const sonnet = controlsOf({ model: 'sonnet' }, 'b', { combine: true, caller: undefined })[0]!;
  const fast = controlsOf({ fast: true }, 'c', BY)[0]!;
  it('the same kind replaces the older one where it stood, with its own caller', () => {
    expect(foldControl([haiku, fast], sonnet)).toEqual([sonnet, fast]);
    expect(foldControl([haiku, fast], sonnet)[0]?.caller).toBeUndefined();
  });
  it('another kind is added after, and each keeps the caller that asked for it', () => {
    expect(foldControl([haiku], fast)).toEqual([haiku, fast]);
  });

  describe('the model stays BEFORE the effort and fast mode, whatever order they were asked in', () => {
    const effort = controlsOf({ effort: 'high' }, 'e', SPLIT)[0]!;
    it('a new model folded onto a pending effort goes in front of it', () => {
      expect(foldControl([effort], haiku)).toEqual([haiku, effort]);
    });
    it('and in front of a pending fast switch as well', () => {
      expect(foldControl([effort, fast], haiku)).toEqual([haiku, effort, fast]);
    });
    it('a Claude model-and-effort request landing on a pending effort applies model then the NEW effort', () => {
      const asked = controlsOf({ model: 'haiku', effort: 'low' }, 'n', SPLIT);
      const folded = asked.reduce(foldControl, [effort] as readonly (typeof effort)[]);
      expect(folded.map(control => control.request)).toEqual([
        { action: 'model', model: 'haiku' },
        { action: 'effort', effort: 'low' },
      ]);
    });
    it('a model that carries its effort (Codex) replaces a pending effort: it must not win over the newer one', () => {
      const together = controlsOf({ model: 'haiku', effort: 'low' }, 'n', BY)[0]!;
      expect(foldControl([effort, fast], together)).toEqual([together, fast]);
    });
    it('a model that carries its effort replaces a queued model in place and drops a pending effort behind it', () => {
      const together = controlsOf({ model: 'sonnet', effort: 'low' }, 'n', BY)[0]!;
      expect(foldControl([haiku, effort], together)).toEqual([together]);
    });
  });
});

describe('changeOf and wordsOf', () => {
  it('reads the change back out of the controls', () => {
    const controls = [
      ...controlsOf({ model: 'haiku', effort: 'low' }, 'a', BY),
      ...controlsOf({ effort: 'high' }, 'b', BY),
      ...controlsOf({ fast: false }, 'c', BY),
    ];
    expect(changeOf(controls)).toEqual({ model: 'haiku', effort: 'high', fast: false });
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
  it('says every part, and fast as on or off', () => {
    expect(wordsOf({ model: 'haiku', effort: 'low', fast: true })).toBe('model haiku, effort low, fast on');
    expect(wordsOf({ fast: false })).toBe('fast off');
  });
});

describe('heldNotice', () => {
  it('tells the owner which ferret asked, what it would cost, and the one command that allows it', () => {
    const notice = heldNotice('f3' as FerretId, SELF, 'fy');
    expect(notice).toMatchObject({
      title: 'f1 asked to turn fast mode on for f3',
      about: { kind: 'ferret', ref: 'f3' },
      raisedBy: 'daemon',
    });
    expect(notice.why).toContain('costs more');
    expect(notice.why).toContain('later ferrets');
    expect(notice.howToResolve).toBe('To allow it, run: fy ferret fast on --ferret f3');
  });
  it('names a ferret asking for itself once', () => {
    expect(heldNotice(SELF, SELF, 'fy').title).toBe('f1 asked to turn its own fast mode on');
  });
});
