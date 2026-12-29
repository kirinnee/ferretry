import { describe, expect, it } from 'bun:test';
import type { FerretDetails, RuntimeModelCatalog } from '../../../../../contract/index.ts';
import { ferretId } from '../../../../../contract/testing/index.ts';
import { PickKeeper, type PickKeeperPorts } from '../../../../../daemon/lib/session/runtime-control/pick-keeper.ts';

const FERRET = ferretId('fern');
const NOW = '2027-01-15T09:00:00.000Z';
const levels = (...values: string[]) => values.map(value => ({ value, label: value }));
const SERVED = {
  choices: [
    { value: 'opus', label: 'Opus', reasoningEfforts: levels('low', 'high') },
    { value: 'plain', label: 'Plain', reasoningEfforts: levels() },
  ],
  catalog: { customIds: false },
} as unknown as RuntimeModelCatalog;

/** The three places a pick is written to, in memory. */
const world = (over: Partial<PickKeeperPorts> = {}, options: Record<string, unknown> = {}) => {
  const state = {
    details: { title: 'Seeds', options } as FerretDetails,
    basis: undefined as string | undefined,
    config: {
      id: 'fern',
      ...(options.effort === undefined ? {} : { launchReasoningEffort: options.effort }),
    } as Record<string, unknown>,
    lost: [] as unknown[],
    writes: 0,
  };
  const keeper = new PickKeeper({
    now: () => NOW,
    served: async () => SERVED,
    details: () => state.details,
    launchedAt: () => '2027-01-15T08:00:00.000Z',
    writeDetails: async (_ferret, details) => {
      state.details = details;
      state.writes += 1;
    },
    rebase: async (_ferret, model) => {
      state.basis = model;
    },
    updateConfig: async (_ferret, change) => {
      state.config = change(state.config as never);
    },
    exclusive: async (_ferret, work) => await work(),
    runs: async () => 'opus',
    notKept: (_ferret, error) => void state.lost.push(error),
    ...over,
  });
  return { state, keeper };
};

describe('a pick made on a running ferret', () => {
  it('is written where a resume, a restart and a move read it, and everything else stays', async () => {
    const { state, keeper } = world({}, { effort: 'low', label: 'warden' });

    await keeper.record(FERRET, { model: 'opus' });

    expect(state.details).toEqual({
      title: 'Seeds',
      options: { label: 'warden', model: 'opus', effort: 'low' },
    } as never);
    expect(state.basis).toBe('opus');
    expect(state.config).toEqual({
      id: 'fern',
      model: 'opus',
      modelHint: 'opus',
      launchModelSource: 'requested',
      launchReasoningEffort: 'low',
    });
    expect(keeper.modelPickedAt(FERRET)).toBe(NOW);
  });

  it('of an effort alone touches no model, and is no newer model', async () => {
    const { state, keeper } = world({}, { model: 'opus' });

    await keeper.record(FERRET, { effort: 'high' });

    expect(state.details.options as unknown).toEqual({ model: 'opus', effort: 'high' });
    expect(state.basis).toBeUndefined();
    expect(state.config).toEqual({ id: 'fern', launchReasoningEffort: 'high' });
    expect(keeper.modelPickedAt(FERRET)).toBeUndefined();
  });

  it('of a model that takes no level drops the level picked before; one named with it stands', async () => {
    const { state, keeper } = world({}, { model: 'opus', effort: 'high' });

    await keeper.record(FERRET, { model: 'plain' });
    expect(state.details.options as unknown).toEqual({ model: 'plain' });
    expect(state.config).not.toHaveProperty('launchReasoningEffort');

    await keeper.record(FERRET, { model: 'opus', effort: 'low' });
    expect(state.details.options as unknown).toEqual({ model: 'opus', effort: 'low' });
  });

  it('judges a level only the session document holds, too', async () => {
    const { state, keeper } = world();
    state.config = { id: 'fern', launchReasoningEffort: 'high' };

    await keeper.record(FERRET, { model: 'opus' });
    expect(state.details.options as unknown).toEqual({ model: 'opus' });
    expect(state.config).toMatchObject({ model: 'opus', launchReasoningEffort: 'high' });

    await keeper.record(FERRET, { model: 'plain' });
    expect(state.config).not.toHaveProperty('launchReasoningEffort');
  });

  it('keeps the level where nobody can say what the new model takes', async () => {
    const cases: Partial<PickKeeperPorts>[] = [
      { served: async () => undefined },
      { served: async () => Promise.reject(new Error('the runtime cannot be read')) },
      // Served, and this model is not on its list (an id of the person's own).
      { served: async () => ({ ...SERVED, choices: [] }) as RuntimeModelCatalog },
    ];
    for (const over of cases) {
      const { state, keeper } = world(over, { effort: 'high' });
      await keeper.record(FERRET, { model: 'plain' });
      expect(state.details.options as unknown).toEqual({ model: 'plain', effort: 'high' });
    }
  });
});

describe('a level set by hand in the pane', () => {
  const at = '2027-01-15T08:30:00.000Z';

  it('is kept like a pick, once, whatever level stood before', async () => {
    for (const options of [{ effort: 'high' }, {}]) {
      const { state, keeper } = world({}, options);

      await keeper.set(FERRET, { level: 'low', at });
      expect(state.details.options as unknown).toEqual({ effort: 'low' });
      expect(state.config).toMatchObject({ launchReasoningEffort: 'low' });

      // Every look tells it again: nothing is written a second time.
      const written = state.details;
      await keeper.set(FERRET, { level: 'low', at });
      expect(state.details).toBe(written);
    }
  });

  it('of an earlier run says nothing about this one, nor one of a run whose launch is not known', async () => {
    const earlier = world({}, { effort: 'high' });
    await earlier.keeper.set(FERRET, { level: 'max', at: '2027-01-15T07:00:00.000Z' });
    const unknown = world({ launchedAt: () => undefined }, { effort: 'high' });
    await unknown.keeper.set(FERRET, { level: 'max', at });

    expect(earlier.state.details.options as unknown).toEqual({ effort: 'high' });
    expect(unknown.state.details.options as unknown).toEqual({ effort: 'high' });
  });

  it('is judged behind a change Ferretry is making, which types the same command', async () => {
    const { state, keeper } = world(
      {
        exclusive: async (_ferret, work) => {
          await keeper.record(FERRET, { effort: 'low' });
          state.writes = 0;
          await work();
        },
      },
      { effort: 'high' },
    );

    await keeper.set(FERRET, { level: 'low', at });

    expect(state.details.options as unknown).toEqual({ effort: 'low' });
    expect(state.writes).toBe(0);
  });

  it('that the model does not take is no pick; where the model is not known it is', async () => {
    let asked = 0;
    const served = async () => {
      asked += 1;
      return SERVED;
    };
    const refused = world({ runs: async () => 'plain', served }, { effort: 'high' });
    await refused.keeper.set(FERRET, { level: 'low', at });
    // The next look tells it again, and the runtime is not asked again.
    await refused.keeper.set(FERRET, { level: 'low', at });
    expect(asked).toBe(1);
    const unknown = world({ runs: async () => undefined }, { effort: 'high' });
    await unknown.keeper.set(FERRET, { level: 'low', at });

    expect(refused.state.details.options as unknown).toEqual({ effort: 'high' });
    expect(unknown.state.details.options as unknown).toEqual({ effort: 'low' });
  });

  it('back to the model’s own gives the pick up, and is nothing where nobody picked', async () => {
    const { state, keeper } = world({}, { model: 'opus', effort: 'high' });
    await keeper.set(FERRET, { level: 'auto', at });
    expect(state.details.options as unknown).toEqual({ model: 'opus' });
    expect(state.config).not.toHaveProperty('launchReasoningEffort');

    state.writes = 0;
    await keeper.set(FERRET, { level: 'auto', at: '2027-01-15T08:31:00.000Z' });
    expect(state.writes).toBe(0);
  });

  it('that cannot be written is said, and breaks nothing', async () => {
    const fault = new Error('no space left');
    const { state, keeper } = world({ writeDetails: async () => Promise.reject(fault) }, { effort: 'high' });

    await keeper.set(FERRET, { level: 'low', at });

    expect(state.lost).toEqual([fault]);
  });
});
