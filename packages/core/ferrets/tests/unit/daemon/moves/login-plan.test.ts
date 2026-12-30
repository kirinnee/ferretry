import { describe, expect, test } from 'bun:test';
import type { RuntimeModelCatalog } from '../../../../contract/view/runtime-control.ts';
import { launchToKeep, type LoginPlanRequest, planLoginMove } from '../../../../daemon/lib/moves/login-plan.ts';
import type { SessionConfig, SessionState } from '../../../../daemon/lib/protocol/session.ts';

const OPUS = 'claude-opus-5';
const SONNET = 'claude-sonnet-5';

const choice = (value: string, context?: number, options: { default?: boolean; efforts?: string[] } = {}) => ({
  value,
  label: value,
  ...(context === undefined ? {} : { context }),
  ...(options.default === true ? { isDefault: true as const } : {}),
  reasoningEfforts: (options.efforts ?? ['low', 'high']).map(effort => ({ value: effort })),
});
const catalog = (choices: RuntimeModelCatalog['choices'], customIds?: boolean): RuntimeModelCatalog => ({
  harness: 'claude',
  source: 'wrapper-inventory',
  choices,
  ...(customIds === undefined ? {} : { catalog: { id: 'models', label: 'Models', customIds } }),
});

/** The source serves opus on 1M and defaults to sonnet; the target serves both on 200k and defaults to opus. */
const SOURCE = catalog([choice(OPUS, 1_000_000), choice(SONNET, 200_000, { default: true })]);
const TARGET = catalog([choice(OPUS, 200_000, { default: true }), choice(SONNET, 200_000)]);

const config = (fields: Partial<SessionConfig> = {}): SessionConfig =>
  ({
    createdAt: '2026-11-01T00:00:00.000Z',
    ...fields,
  }) as SessionConfig;
const state = (fields: Partial<SessionState> = {}): SessionState => ({ ...fields }) as SessionState;

const plan = (fields: Partial<LoginPlanRequest> = {}) =>
  planLoginMove({
    config: config(),
    state: state(),
    requestedModel: undefined,
    allowContextDowngrade: false,
    source: SOURCE,
    target: TARGET,
    ...fields,
  });

describe('planLoginMove: which model a ferret lands on', () => {
  test('a ferret on the source runtime’s default lands on the TARGET’s default: a default does not follow it', () => {
    expect(plan({ config: config({ model: SONNET, launchModelSource: 'account-default' }) })).toMatchObject({
      kind: 'planned',
      model: OPUS,
      modelSource: 'account-default',
      kept: false,
    });
  });

  test('a ferret that recorded no model lands on the target’s default', () => {
    expect(plan()).toMatchObject({ kind: 'planned', model: OPUS, modelSource: 'account-default', kept: false });
  });

  test('a model a person picked is kept when the target serves it, and stays the person’s pick', () => {
    expect(plan({ config: config({ model: SONNET, launchModelSource: 'requested' }) })).toMatchObject({
      kind: 'planned',
      model: SONNET,
      modelSource: 'requested',
      kept: true,
    });
  });

  test('a kept model keeps the selector the ferret records it with', () => {
    const target = catalog([choice(OPUS, 1_000_000, { default: true })]);
    expect(
      plan({ config: config({ model: `${OPUS}[1m]`, launchModelSource: 'requested' }), target, source: undefined }),
    ).toMatchObject({ kind: 'planned', model: `${OPUS}[1m]`, kept: true });
  });

  test('a picked model the target does not serve falls to the target’s default, as a start would', () => {
    expect(plan({ config: config({ model: 'claude-legacy', launchModelSource: 'requested' }) })).toMatchObject({
      kind: 'planned',
      model: OPUS,
      modelSource: 'account-default',
      kept: false,
    });
  });

  test('a model `/model` switched to, reported after the last decision, is the one that goes', () => {
    expect(
      plan({
        config: config({ model: SONNET, launchModelSource: 'account-default' }),
        state: state({ observedModel: OPUS, observedModelAt: '2026-11-02T00:00:00.000Z' }),
        allowContextDowngrade: true,
      }),
    ).toMatchObject({ kind: 'planned', model: OPUS, modelSource: 'requested', kept: true });
  });

  test('the model the request names wins, and is the person’s pick', () => {
    expect(plan({ requestedModel: SONNET })).toMatchObject({
      kind: 'planned',
      model: SONNET,
      modelSource: 'requested',
      kept: false,
    });
  });

  test('a model the target does not serve is refused with what it does serve', () => {
    const refused = plan({ requestedModel: 'gpt-none' });
    expect(refused.kind).toBe('unservable_model');
    expect(refused).toMatchObject({ reason: expect.stringContaining(`${OPUS}, ${SONNET}`) });
  });

  test('a runtime whose catalogue allows custom ids serves a model it does not list', () => {
    const open = catalog([choice(OPUS, 200_000, { default: true })], true);
    // Its window is unknown, so a move that knows its current window needs the person's say-so (the window tests below).
    expect(plan({ requestedModel: 'anything', target: open, allowContextDowngrade: true })).toMatchObject({
      kind: 'planned',
      model: 'anything',
    });
  });

  test('a runtime that names no models runs on its own default: no model is recorded, and a named one is refused', () => {
    const bare = catalog([]);
    expect(plan({ config: config({ model: SONNET, launchModelSource: 'requested' }), target: bare })).toMatchObject({
      kind: 'planned',
      model: undefined,
      modelSource: 'account-default',
      kept: false,
    });
    expect(plan({ requestedModel: SONNET, target: bare }).kind).toBe('unservable_model');
  });
});

describe('planLoginMove: the window', () => {
  const onOpus = config({ model: OPUS, launchModelSource: 'requested' });

  test('a smaller window is refused with both windows, unless it is accepted', () => {
    expect(plan({ config: onOpus })).toMatchObject({
      kind: 'context_downgrade',
      downgrade: { model: OPUS, targetWindow: 200_000, currentWindow: 1_000_000 },
    });
    expect(plan({ config: onOpus, allowContextDowngrade: true }).kind).toBe('planned');
  });

  test('the window the harness reports about itself is ground truth over what the catalogue says', () => {
    expect(plan({ config: onOpus, state: state({ contextWindow: 150_000 }) }).kind).toBe('planned');
    expect(plan({ config: config({ model: SONNET }), state: state({ contextWindow: 1_000_000 }) }).kind).toBe(
      'context_downgrade',
    );
  });

  test('the OWNER’s own number beats the harness report; with none, the report beats the list', () => {
    const owned = (context: number) =>
      catalog([
        { ...choice(OPUS, context), contextSource: 'owner' as const },
        choice(SONNET, 200_000, { default: true }),
      ]);
    // The harness says 1,000,000 but the owner says 150,000: the ferret is judged to run in 150,000, so 200,000 is no downgrade.
    expect(plan({ config: onOpus, source: owned(150_000), state: state({ contextWindow: 1_000_000 }) }).kind).toBe(
      'planned',
    );
    // The owner says 1,000,000 and the harness reports 150,000: the owner still wins, so 200,000 is a downgrade.
    expect(plan({ config: onOpus, source: owned(1_000_000), state: state({ contextWindow: 150_000 }) })).toMatchObject({
      kind: 'context_downgrade',
      downgrade: { currentWindow: 1_000_000 },
    });
    // A list number that is not the owner’s does not beat the report.
    expect(plan({ config: onOpus, state: state({ contextWindow: 150_000 }) }).kind).toBe('planned');
  });

  test('a Codex ferret is judged by the 475,000 it reports, not the 500,000 listed', () => {
    const listed = catalog([choice('gpt-6.2-sol', 475_000, { default: true })]);
    const target = catalog([choice('gpt-6.2-sol', 475_000, { default: true })]);
    const onSol = config({ model: 'gpt-6.2-sol', launchModelSource: 'requested' });
    expect(plan({ config: onSol, source: listed, target, state: state({ contextWindow: 475_000 }) }).kind).toBe(
      'planned',
    );
  });

  test('a window nobody states stays unknown and is no downgrade', () => {
    const none = catalog([choice(OPUS, undefined, { default: true })]);
    expect(plan({ config: onOpus, source: none }).kind).toBe('planned');
  });

  test('an equal or larger window is no downgrade', () => {
    const big = catalog([choice(OPUS, 1_000_000, { default: true })]);
    expect(plan({ config: onOpus, target: big }).kind).toBe('planned');
  });

  test('an unknown SOURCE window stays planned: nothing is cut off on a guess', () => {
    expect(plan({ config: onOpus, source: undefined }).kind).toBe('planned');
    expect(plan({ config: onOpus, source: catalog([choice(OPUS, undefined, { default: true })]) }).kind).toBe(
      'planned',
    );
  });

  test('the SAME model on a target that states no window keeps its window and is planned', () => {
    const unstated = catalog([choice(OPUS, undefined, { default: true })]);
    expect(plan({ config: onOpus, target: unstated }).kind).toBe('planned');
  });

  test('a custom id never borrows the default’s window, even a default as large as the current one', () => {
    const big = catalog([choice(OPUS, 1_000_000, { default: true })], true);
    const refused = plan({ config: onOpus, target: big, requestedModel: 'my-custom-model' });
    expect(refused).toMatchObject({
      kind: 'context_downgrade',
      reason: expect.stringContaining("the target's window is unknown"),
    });
    expect(refused).not.toHaveProperty('downgrade');
    expect(
      plan({ config: onOpus, target: big, requestedModel: 'my-custom-model', allowContextDowngrade: true }).kind,
    ).toBe('planned');
    // Naming the listed model is still judged by its own listed window.
    expect(plan({ config: onOpus, target: big, requestedModel: OPUS }).kind).toBe('planned');
  });

  test('a CHANGED model whose target window is unknown, from a known window, is refused until accepted', () => {
    const unstated = catalog([choice(SONNET, undefined, { default: true })]);
    const refused = plan({ config: onOpus, target: unstated });
    expect(refused.kind).toBe('context_downgrade');
    expect(refused).toMatchObject({ reason: expect.stringContaining("the target's window is unknown") });
    expect(refused).not.toHaveProperty('downgrade');
    expect(plan({ config: onOpus, target: unstated, allowContextDowngrade: true }).kind).toBe('planned');
    // A custom id the target lists nowhere is the same: unknown, whatever the default lists.
    const open = catalog([choice(SONNET, 200_000, { default: true })], true);
    const custom = plan({ config: onOpus, target: open, requestedModel: 'my-custom-model' });
    expect(custom).toMatchObject({
      kind: 'context_downgrade',
      reason: expect.stringContaining("the target's window is unknown"),
    });
    expect(custom).not.toHaveProperty('downgrade');
    // A target that names no model at all runs on its harness's own default and was never checked: still planned.
    expect(plan({ config: onOpus, target: catalog([]) }).kind).toBe('planned');
  });

  describe('a model chosen in a running chat (retuned)', () => {
    test('a size known for the present model and none for the new one goes through: the agent holds its own context', () => {
      const unstated = catalog([choice(SONNET, undefined, { default: true })]);
      expect(plan({ config: onOpus, target: unstated, requestedModel: SONNET, retuned: true }).kind).toBe('planned');
      // The same request is still refused for any other move.
      expect(plan({ config: onOpus, target: unstated, requestedModel: SONNET }).kind).toBe('context_downgrade');
    });

    test('a smaller known window is refused while the chat’s real use is unknown, with both windows', () => {
      const small = catalog([choice(SONNET, 200_000, { default: true })]);
      expect(plan({ config: onOpus, target: small, requestedModel: SONNET, retuned: true })).toMatchObject({
        kind: 'context_downgrade',
        downgrade: { model: SONNET, targetWindow: 200_000 },
      });
    });

    test('a smaller known window goes through when the chat’s real use fits it, and is refused when it does not', () => {
      const small = catalog([choice(SONNET, 200_000, { default: true })]);
      const fits = plan({
        config: onOpus,
        state: state({ contextTokens: 20_000 }),
        target: small,
        requestedModel: SONNET,
        retuned: true,
      });
      expect(fits.kind).toBe('planned');
      const over = plan({
        config: onOpus,
        state: state({ contextTokens: 300_000 }),
        target: small,
        requestedModel: SONNET,
        retuned: true,
      });
      expect(over.kind).toBe('context_downgrade');
      // The real use is read only for a retune: another move still judges by the model's window.
      expect(
        plan({ config: onOpus, state: state({ contextTokens: 20_000 }), target: small, requestedModel: SONNET }).kind,
      ).toBe('context_downgrade');
    });
  });
});

describe('planLoginMove: the effort', () => {
  const picked = (effort: string) =>
    config({ model: SONNET, launchModelSource: 'requested', launchReasoningEffort: effort });

  test('goes with the ferret when the target’s model takes it', () => {
    expect(plan({ config: picked('high') })).toMatchObject({ kind: 'planned', effort: 'high' });
  });

  test('is dropped (the login’s own) when the target’s model lists efforts without it', () => {
    expect(plan({ config: picked('xhigh') })).toMatchObject({ kind: 'planned', effort: undefined });
  });

  test('is dropped when a catalogue that describes the model says it takes none', () => {
    const none = catalog([choice(SONNET, 200_000, { default: true, efforts: [] })], false);
    expect(plan({ config: picked('high'), target: none })).toMatchObject({ kind: 'planned', effort: undefined });
  });

  test('is carried when the catalogue says nothing about efforts (it is not asked to prove a negative)', () => {
    const silent = catalog([choice(SONNET, 200_000, { default: true, efforts: [] })]);
    expect(plan({ config: picked('high'), target: silent })).toMatchObject({ kind: 'planned', effort: 'high' });
  });

  test('none recorded is none carried', () => {
    expect(plan()).toMatchObject({ kind: 'planned', effort: undefined });
  });
});

describe('launchToKeep: what a move that changes neither has to land on', () => {
  const LATER = '2026-11-01T00:05:00.000Z';
  test.each([
    [
      'the model and the effort named at the start',
      { model: OPUS, launchReasoningEffort: 'high' },
      {},
      SOURCE,
      { model: OPUS, effort: 'high' },
    ],
    [
      'a model reported since',
      { model: OPUS },
      { observedModel: SONNET, observedModelAt: LATER },
      SOURCE,
      { model: SONNET },
    ],
    ['none named, none reported yet: the one its runtime launches with', {}, {}, SOURCE, { model: SONNET }],
    [
      'none named, one reported: that one, never the default',
      {},
      { observedModel: OPUS, observedModelAt: LATER },
      SOURCE,
      { model: OPUS },
    ],
    ['none named, and a report nobody can date: not known', {}, { observedModel: OPUS }, SOURCE, undefined],
    ['none named, and no list', {}, {}, undefined, undefined],
    ['none named, and a list with no default', {}, {}, catalog([choice(OPUS)]), undefined],
  ] as const)('%s', (_name, asked, seen, source, expected) => {
    expect(launchToKeep(config(asked as Partial<SessionConfig>), state(seen as Partial<SessionState>), source)).toEqual(
      expected,
    );
  });
});
