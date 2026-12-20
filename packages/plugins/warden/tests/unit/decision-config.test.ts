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
  wardenNamesJevKey,
} from '../../contract/index.ts';

const named = { enabled: true } as const;

describe('decisionApi in warden.yaml', () => {
  test('every key is optional; the defaults are Jev, 0.8, 3 s, 60 an hour, off', () => {
    expect(DecisionApiFileSchema.parse({})).toEqual({});
    expect(effectiveDecisionApi(undefined, false)).toEqual({
      named: false,
      enabled: false,
      provider: 'jev',
      endpoint: 'https://api.typesafe.ai/v1/systemone',
      model: 'jev-latest',
      cheapModel: undefined,
      smartModel: undefined,
      handoffConfidence: 0.8,
      timeoutMs: 3000,
      callsPerHour: 60,
    });
    expect(effectiveDecisionApi(named, false)).toMatchObject({ named: false, enabled: true });
    expect(effectiveDecisionApi({}, true)).toMatchObject({ named: true, enabled: false });
    expect(effectiveDecisionApi(named, true)).toMatchObject({ named: true, enabled: true });
  });

  test('the Jev key is named in ONE place: `jev.key`, and the block has no key of its own', () => {
    expect(wardenNamesJevKey(undefined)).toBe(false);
    expect(wardenNamesJevKey({})).toBe(false);
    expect(wardenNamesJevKey({ decisionApi: named })).toBe(false);
    expect(wardenNamesJevKey({ jev: { key: WARDEN_JEV_KEY_REFERENCE } })).toBe(true);
    expect(DecisionApiFileSchema.safeParse({ key: WARDEN_JEV_KEY_REFERENCE }).success).toBe(false);
    expect(WardenFileSchema.safeParse({ decisionApi: { key: WARDEN_JEV_KEY_REFERENCE } }).success).toBe(false);
  });

  test('a key of its own, a plain-http endpoint, a handoff under 0.8 or a wild count is refused', () => {
    for (const bad of [
      { key: 'sk-raw' },
      { key: '${secret:OTHER}' },
      { enabled: 'yes' },
      { endpoint: 'http://api.typesafe.ai/x' },
      { handoffConfidence: 0.79 },
      { handoffConfidence: 0.5 },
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
  test('turning it on, another address or model, a lower handoff and more asks are each held', () => {
    expect(decisionApiLoosens(undefined, named)).toEqual(['the decision API may spend the Jev key']);
    expect(decisionApiLoosens({}, { enabled: false })).toEqual([]);
    expect(decisionApiLoosens(named, { ...named, endpoint: 'https://example.test/a' })).toEqual([
      'the decision API is aimed at another address',
    ]);
    expect(decisionApiLoosens(named, { ...named, model: 'other' })).toEqual(['the decision API asks another model']);
    expect(decisionApiLoosens(named, { ...named, cheapModel: 'small' })).toEqual([
      'the decision API asks another model',
    ]);
    expect(decisionApiLoosens({ ...named, handoffConfidence: 0.9 }, { ...named, handoffConfidence: 0.85 })).toEqual([
      'the decision API answers at a lower confidence',
    ]);
    expect(decisionApiLoosens(named, { ...named, smartModel: 'big' })).toEqual([
      'a smart model may answer Yes on a command prompt',
    ]);
    expect(decisionApiLoosens({ ...named, smartModel: 'big' }, { ...named, smartModel: 'bigger' })).toEqual([
      'a smart model may answer Yes on a command prompt',
    ]);
    expect(decisionApiLoosens(named, { ...named, callsPerHour: 61 })).toEqual([
      'more decision API asks an hour are allowed',
    ]);
  });

  test('turning it off, a higher bar, fewer asks and a slower timeout never loosen', () => {
    expect(decisionApiLoosens(named, undefined)).toEqual([]);
    expect(decisionApiLoosens(named, { ...named, handoffConfidence: 0.9, callsPerHour: 10, timeoutMs: 9000 })).toEqual(
      [],
    );
    expect(decisionApiLoosens(undefined, undefined)).toEqual([]);
    expect(decisionApiLoosens({ ...named, smartModel: 'big' }, named)).toEqual([]);
    expect(decisionApiLoosens({ ...named, smartModel: 'big' }, { ...named, smartModel: 'big' })).toEqual([]);
  });

  test('the warden’s own loosening list carries them', () => {
    expect(wardenLoosens({}, { decisionApi: named })).toContain('the decision API may spend the Jev key');
    expect(wardenLoosens({ decisionApi: named }, { decisionApi: named })).toEqual([]);
  });
});
