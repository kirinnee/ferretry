import { describe, expect, it } from 'bun:test';
import { modelReadout, type RuntimeSessionView, sameModel } from '../../../app/lib/session-view.ts';

const view = (model: string, observedModel?: string): RuntimeSessionView => ({
  config: { id: 'zoe', harness: 'claude-code', model },
  state: { status: 'idle', ...(observedModel === undefined ? {} : { observedModel }) },
});

describe('the model chip names the chosen model until the harness reports one', () => {
  it('with no choice, is the harness’s report, else the launch, and says a served model that is not the one launched', () => {
    expect(modelReadout(view('sonnet'), undefined)).toEqual({ model: 'sonnet', pending: false });
    expect(modelReadout(view('sonnet', 'sonnet'), undefined)).toEqual({ model: 'sonnet', pending: false });
    expect(modelReadout(view('sonnet', 'haiku'), undefined)).toEqual({
      model: 'haiku',
      pending: false,
      mismatch: { asked: 'sonnet', served: 'haiku' },
    });
  });

  it('is the chosen model, pending, while nothing newer than the baseline has been reported', () => {
    expect(modelReadout(view('sonnet'), { model: 'opus', baseline: undefined })).toEqual({
      model: 'opus',
      pending: true,
    });
    expect(modelReadout(view('sonnet', 'sonnet'), { model: 'opus', baseline: 'sonnet' })).toEqual({
      model: 'opus',
      pending: true,
    });
  });

  it('is the observed model once reported, with the pair named only when they differ (a selector aside)', () => {
    expect(modelReadout(view('sonnet', 'opus'), { model: 'opus[1m]', baseline: undefined })).toEqual({
      model: 'opus',
      pending: false,
    });
    expect(modelReadout(view('sonnet', 'haiku'), { model: 'opus', baseline: 'sonnet' })).toEqual({
      model: 'haiku',
      pending: false,
      mismatch: { asked: 'opus', served: 'haiku' },
    });
    expect(sameModel('a[1m]', 'a')).toBe(true);
  });
});
