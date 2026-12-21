/**
 * THE MODEL-EVIDENCE MARKER (U-NOTICE fix round 1). `observedModelAt` moves with ANY runtime evidence (an effort or a
 * fast-mode record too), so a surface cannot tell from it whether the harness said anything about the MODEL since a
 * choice. `observedModelEvidenceAt` moves only when a record NAMED a model — also the same model again.
 *
 * RED FIRST: written and run before the marker existed; each case failed there.
 */
import { describe, expect, it } from 'bun:test';
import {
  observedModelStatePatch,
  projectObservedModel,
} from '../../../../../daemon/lib/session/observer/observed-runtime.ts';
import type { TranscriptEvent } from '../../../../../daemon/lib/session/peers/transcript.ts';

const T1 = '2026-12-21T10:00:00.000Z';
const T2 = '2026-12-21T10:05:00.000Z';
const T3 = '2026-12-21T10:09:00.000Z';

const usage = (model: string, timestamp: string): TranscriptEvent =>
  ({ kind: 'usage', timestamp, usage: { model, inputTokens: 1 } }) as unknown as TranscriptEvent;
const settings = (fields: Record<string, string>, timestamp: string): TranscriptEvent =>
  ({ kind: 'settings', timestamp, settings: fields }) as unknown as TranscriptEvent;

describe('the instant of the newest record that named a model', () => {
  it('is the newest model-naming record, not the newest record of any runtime evidence', () => {
    const observed = projectObservedModel([usage('claude-sonnet-5', T1), settings({ reasoningEffort: 'high' }, T2)]);
    expect(observed.model).toBe('claude-sonnet-5');
    expect(observed.at).toBe(T2);
    expect((observed as { modelAt?: string }).modelAt).toBe(T1);
  });

  it('moves again for a fresh report of the SAME model', () => {
    const observed = projectObservedModel([usage('claude-sonnet-5', T1), usage('claude-sonnet-5', T3)]);
    expect((observed as { modelAt?: string }).modelAt).toBe(T3);
  });
});

describe('the state patch carries the marker', () => {
  it('writes it when a record names the model again, though the model itself did not change', () => {
    const current = { observedModel: 'claude-sonnet-5', observedModelAt: T1, observedModelEvidenceAt: T1 };
    const observed = projectObservedModel([usage('claude-sonnet-5', T3)]);
    expect(observedModelStatePatch(current, observed)).toMatchObject({ observedModelEvidenceAt: T3 });
  });

  it('leaves it alone for an effort-only record, which moves observedModelAt', () => {
    const current = { observedModel: 'claude-sonnet-5', observedModelAt: T1, observedModelEvidenceAt: T1 };
    const patch = observedModelStatePatch(current, projectObservedModel([settings({ reasoningEffort: 'low' }, T3)]));
    expect(patch).toMatchObject({ observedModelAt: T3 });
    expect(patch).not.toHaveProperty('observedModelEvidenceAt', T3);
  });
});
