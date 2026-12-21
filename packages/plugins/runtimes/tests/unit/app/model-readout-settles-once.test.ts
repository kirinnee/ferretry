/**
 * A CHOICE SETTLES ONCE, ON FRESH MODEL EVIDENCE (U-NOTICE fix round 1, review of 5747cf4f57).
 *
 * The chip used to treat every report equal to the model observed AT CHOICE TIME as stale. So Sonnet observed → Opus chosen →
 * Claude still reports Sonnet left the chip pending Opus for ever, and a later switch back to Sonnet (another client) revived
 * a choice that was already resolved. The marker is `observedModelEvidenceAt`: the instant the harness last NAMED a model.
 *
 * RED FIRST: these failed against the baseline-only comparison.
 */
import { describe, expect, it } from 'bun:test';
import { modelReadout, type RuntimeSessionView } from '../../../app/lib/session-view.ts';

const T1 = '2026-12-21T10:00:00.000Z';
const T2 = '2026-12-21T10:05:00.000Z';
const T3 = '2026-12-21T10:09:00.000Z';

const view = (observedModel: string, evidenceAt: string): RuntimeSessionView =>
  ({
    config: { id: 'zoe', harness: 'claude-code', model: 'sonnet' },
    state: { status: 'idle', observedModel, observedModelEvidenceAt: evidenceAt },
  }) as unknown as RuntimeSessionView;

describe('a fresh report with the model that was already running', () => {
  const chosen = { model: 'opus', baseline: 'sonnet', baselineAt: T1 };

  it('is still pending while the only report is the one seen at choice time', () => {
    expect(modelReadout(view('sonnet', T1), chosen)).toEqual({ model: 'opus', pending: true });
  });

  it('settles on a NEWER report of the same model id, names the observed model and says why', () => {
    expect(modelReadout(view('sonnet', T2), chosen)).toEqual({
      model: 'sonnet',
      pending: false,
      mismatch: { asked: 'opus', served: 'sonnet' },
    });
  });
});

describe('a settled choice is not revived', () => {
  it('follows the observed model after another client returns to the baseline, with no stale explanation', () => {
    const settled = { model: 'opus', baseline: 'sonnet', baselineAt: T1, settled: 'opus' };
    expect(modelReadout(view('sonnet', T3), settled)).toEqual({ model: 'sonnet', pending: false });
  });

  it('keeps naming the pair while the observed model is still the one it settled on', () => {
    const settled = { model: 'opus', baseline: 'sonnet', baselineAt: T1, settled: 'sonnet' };
    expect(modelReadout(view('sonnet', T3), settled)).toEqual({
      model: 'sonnet',
      pending: false,
      mismatch: { asked: 'opus', served: 'sonnet' },
    });
  });
});
