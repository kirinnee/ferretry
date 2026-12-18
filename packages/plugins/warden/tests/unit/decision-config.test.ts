/** E13: `decisionApi` in warden.yaml — the schema, the defaults, what loosens (held for the owner), and that it is no setting. */
import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_WARDEN_CONFIG,
  DecisionApiFileSchema,
  decisionApiLoosens,
  effectiveDecisionApi,
  effectiveWardenConfig,
  WARDEN_JEV_KEY_REFERENCE,
  WardenFileSchema,
  WardenSettingsPatchSchema,
  wardenLoosens,
} from '../../contract/index.ts';

const named = { key: WARDEN_JEV_KEY_REFERENCE } as const;

describe('decisionApi in warden.yaml', () => {
  test('every key is optional; the defaults are Jev, 0.8, 3 s, 60 an hour, unnamed', () => {
    expect(DecisionApiFileSchema.parse({})).toEqual({});
    expect(effectiveDecisionApi(undefined)).toEqual({
      named: false,
      provider: 'jev',
      endpoint: 'https://api.typesafe.ai/v1/systemone',
      model: 'jev-latest',
      cheapModel: undefined,
      handoffConfidence: 0.8,
      timeoutMs: 3000,
      callsPerHour: 60,
    });
    expect(effectiveDecisionApi(named).named).toBe(true);
  });

  test('a raw key, another secret, a plain-http endpoint, a low handoff or a wild count is refused', () => {
    for (const bad of [
      { key: 'sk-raw' },
      { key: '${secret:OTHER}' },
      { endpoint: 'http://api.typesafe.ai/x' },
      { handoffConfidence: 0.4 },
      { timeoutMs: 100_000 },
      { callsPerHour: 0 },
      { provider: 'other' },
      { extra: 1 },
    ])
      expect(DecisionApiFileSchema.safeParse(bad).success).toBe(false);
  });

  test('it is a file key only: it is not a setting, so settings never carry it and a save cannot name it', () => {
    expect(WardenFileSchema.safeParse({ decisionApi: named }).success).toBe(true);
    expect(WardenSettingsPatchSchema.safeParse({ decisionApi: named }).success).toBe(false);
    expect(effectiveWardenConfig({ decisionApi: { ...named, callsPerHour: 5 } })).toEqual(DEFAULT_WARDEN_CONFIG);
  });
});

describe('what loosens', () => {
  test('naming the key, another address or model, a lower handoff and more asks are each held', () => {
    expect(decisionApiLoosens(undefined, named)).toEqual(['the decision API may spend the Jev key']);
    expect(decisionApiLoosens(named, { ...named, endpoint: 'https://example.test/a' })).toEqual([
      'the decision API is aimed at another address',
    ]);
    expect(decisionApiLoosens(named, { ...named, model: 'other' })).toEqual(['the decision API asks another model']);
    expect(decisionApiLoosens(named, { ...named, cheapModel: 'small' })).toEqual([
      'the decision API asks another model',
    ]);
    expect(decisionApiLoosens(named, { ...named, handoffConfidence: 0.7 })).toEqual([
      'the decision API answers at a lower confidence',
    ]);
    expect(decisionApiLoosens(named, { ...named, callsPerHour: 61 })).toEqual([
      'more decision API asks an hour are allowed',
    ]);
  });

  test('un-naming, a higher bar, fewer asks and a slower timeout never loosen', () => {
    expect(decisionApiLoosens(named, undefined)).toEqual([]);
    expect(decisionApiLoosens(named, { ...named, handoffConfidence: 0.9, callsPerHour: 10, timeoutMs: 9000 })).toEqual(
      [],
    );
    expect(decisionApiLoosens(undefined, undefined)).toEqual([]);
  });

  test('the warden’s own loosening list carries them', () => {
    expect(wardenLoosens({}, { decisionApi: named })).toContain('the decision API may spend the Jev key');
    expect(wardenLoosens({ decisionApi: named }, { decisionApi: named })).toEqual([]);
  });
});
