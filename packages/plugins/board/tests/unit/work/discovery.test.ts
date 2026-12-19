import { describe, expect, test } from 'bun:test';
import {
  DiscoveryOutcomeSchema,
  INQUIRY_KINDS,
  INQUIRY_VARIANTS,
  discoveryDone,
  inquiryTemplate,
  inquirySteps,
  inquiryVariant,
  trackAssumptions,
} from '../../../contract/index.ts';

describe('inquiry kinds', () => {
  test('there are six, each folded kind a named variant of its parent', () => {
    expect(INQUIRY_KINDS).toEqual(['investigation', 'survey', 'scoping', 'evaluation', 'spike', 'risk-review']);
    expect(INQUIRY_VARIANTS.investigation).toBe('verification');
    expect(INQUIRY_VARIANTS.survey).toBe('measurement');
    expect(INQUIRY_VARIANTS.evaluation).toBe('research');
    expect(inquiryVariant('spike')).toBeNull();
  });
});

/** The tracked list of assumptions that are known to fit. */
const tracked = (assumptions: Parameters<typeof trackAssumptions>[0]) => {
  const result = trackAssumptions(assumptions);
  if (!result.ok) throw new Error(result.error.reason);
  return result.value;
};

describe('discoveryDone', () => {
  test('done with no assumptions at all', () => {
    expect(discoveryDone([])).toBe(true);
  });

  test('not done while a blocking assumption is open', () => {
    expect(discoveryDone(tracked([{ text: 'a', blocking: true }]))).toBe(false);
  });

  test('a non-blocking open assumption does not hold it back', () => {
    expect(discoveryDone(tracked([{ text: 'a', blocking: false }]))).toBe(true);
  });

  test('done once every blocking one is settled', () => {
    expect(
      discoveryDone([
        { text: 'a', blocking: true, status: 'settled' },
        { text: 'b', blocking: false, status: 'open' },
      ]),
    ).toBe(true);
    expect(
      discoveryDone([
        { text: 'a', blocking: true, status: 'settled' },
        { text: 'b', blocking: true, status: 'open' },
      ]),
    ).toBe(false);
  });

  test('tracking starts every assumption open and changes nothing else', () => {
    expect(trackAssumptions([{ text: 'a', blocking: true }])).toEqual({
      ok: true,
      value: [{ text: 'a', blocking: true, status: 'open' }],
    });
  });
});

describe('DiscoveryOutcome', () => {
  test('clear', () => {
    expect(DiscoveryOutcomeSchema.safeParse({ outcome: 'clear' }).success).toBe(true);
  });

  test('inconclusive says what was learned and offers at least one option', () => {
    expect(
      DiscoveryOutcomeSchema.safeParse({ outcome: 'inconclusive', learned: 'it is slow', options: ['park', 'drop'] })
        .success,
    ).toBe(true);
    expect(DiscoveryOutcomeSchema.safeParse({ outcome: 'inconclusive', learned: 'x', options: [] }).success).toBe(
      false,
    );
    expect(DiscoveryOutcomeSchema.safeParse({ outcome: 'inconclusive', learned: '', options: ['park'] }).success).toBe(
      false,
    );
    expect(
      DiscoveryOutcomeSchema.safeParse({ outcome: 'inconclusive', learned: 'x', options: ['give-up'] }).success,
    ).toBe(false);
  });

  test('fanned-out names its children, at least one', () => {
    expect(DiscoveryOutcomeSchema.safeParse({ outcome: 'fanned-out', children: ['c1', 'c2'] }).success).toBe(true);
    expect(DiscoveryOutcomeSchema.safeParse({ outcome: 'fanned-out', children: [] }).success).toBe(false);
  });

  test('anything else is refused', () => {
    expect(DiscoveryOutcomeSchema.safeParse({ outcome: 'maybe' }).success).toBe(false);
  });
});

describe('inquiry templates', () => {
  test('the investigation steps are reproduce, isolate, root cause, confirm, bound, in that order', () => {
    expect(inquirySteps('investigation')).toEqual(['Reproduce', 'Isolate', 'Root cause', 'Confirm', 'Bound']);
    const template = inquiryTemplate('investigation');
    const at = ['## Reproduce', '## Isolate', '## Root cause', '## Confirm', '## Bound'].map(h => template.indexOf(h));
    expect(at.every(index => index >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  test.each(INQUIRY_KINDS)('%s spells out numbered steps and when to stop', kind => {
    const template = inquiryTemplate(kind);
    expect(inquirySteps(kind).length).toBeGreaterThanOrEqual(4);
    expect(template).toContain('Step 1.');
    expect(template).toContain(`Step ${inquirySteps(kind).length}.`);
    expect(template).toContain('Stop when the last step is written');
    for (const step of inquirySteps(kind)) expect(template).toContain(`## ${step}`);
  });

  test('a kind with a variant names it in its template; a kind without one does not', () => {
    expect(inquiryTemplate('investigation')).toContain('verification:');
    expect(inquiryTemplate('survey')).toContain('measurement:');
    expect(inquiryTemplate('evaluation')).toContain('research:');
    expect(inquiryTemplate('spike')).not.toContain('Variant');
    expect(inquiryTemplate('scoping')).not.toContain('Variant');
    expect(inquiryTemplate('risk-review')).not.toContain('Variant');
  });
});

describe('discovery outcome lists are unique', () => {
  test('a repeated option or child is refused', () => {
    expect(
      DiscoveryOutcomeSchema.safeParse({ outcome: 'inconclusive', learned: 'x', options: ['park', 'park'] }).success,
    ).toBe(false);
    expect(DiscoveryOutcomeSchema.safeParse({ outcome: 'fanned-out', children: ['a', 'a'] }).success).toBe(false);
    expect(DiscoveryOutcomeSchema.safeParse({ outcome: 'fanned-out', children: ['a', 'b'] }).success).toBe(true);
  });
});
