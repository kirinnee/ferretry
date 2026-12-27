import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { acpDirectSwitch, type AcpApi, type AcpConfig, type AcpSetOutcome } from '@ferretry/plugin-acp/contract';
import { antigravityOptionNames } from '../../daemon/lib/models.ts';

/**
 * What agy says it runs is read in its own family words: it may name the model with its effort on the end
 * (`gemini-3.1-pro-high` for `gemini-3.1-pro`), and that is the same model. Without that, a refused change would read as taken,
 * or a taken one as "kept".
 */
const FERRET = 'f1' as FerretId;

function agy(options: { readonly current?: string; readonly outcome?: AcpSetOutcome }) {
  const told: AcpConfig[] = [];
  const api: Partial<AcpApi> = {
    agentModels: () => (options.current === undefined ? undefined : { current: options.current, available: [] }),
    setOptions: async (_ferret, config) => {
      told.push(config);
      return options.outcome ?? { kind: 'set', confirmed: {} };
    },
  };
  return { told, switch: acpDirectSwitch(() => api as AcpApi, antigravityOptionNames) };
}

describe("agy's model as it reports it", () => {
  test('is the model without the effort on the end, for what the agent runs now', () => {
    expect(agy({ current: 'gemini-3.1-pro-high' }).switch.reported?.(FERRET)).toEqual({ model: 'gemini-3.1-pro' });
    expect(agy({ current: 'gemini-3.8-flash' }).switch.reported?.(FERRET)).toEqual({ model: 'gemini-3.8-flash' });
    expect(agy({ current: 'some-new-model' }).switch.reported?.(FERRET)).toEqual({ model: 'some-new-model' });
    expect(agy({}).switch.reported?.(FERRET)).toBeUndefined();
  });

  test('is the same in the answer to a change, with the level it confirmed', async () => {
    const run = agy({ outcome: { kind: 'set', confirmed: { model: 'gemini-3.1-pro-high', thought_level: 'high' } } });
    expect(await run.switch.apply(FERRET, { model: 'gemini-3.1-pro' })).toEqual({
      kind: 'set',
      confirmed: { model: 'gemini-3.1-pro', effort: 'high' },
    });
    expect(run.told).toEqual([{ model: 'gemini-3.1-pro', thought_level: 'high' }]);
  });

  test('says nothing of a model it did not confirm', async () => {
    const run = agy({ outcome: { kind: 'set', confirmed: { thought_level: 'medium' } } });
    expect(await run.switch.apply(FERRET, { effort: 'medium' })).toEqual({
      kind: 'set',
      confirmed: { effort: 'medium' },
    });
    expect(run.told).toEqual([{ thought_level: 'medium' }]);
  });

  test('a change that names neither a model nor a level is one agy has no option for: it is restarted', async () => {
    const run = agy({});
    expect(await run.switch.apply(FERRET, {})).toEqual({ kind: 'restart' });
    expect(run.told).toEqual([]);
  });
});
