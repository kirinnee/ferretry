/** The models a runtime keeps in the first moment after a start (`last-row.ts`); its effect is `boot-publish-first-moment.test.ts` and its two neighbours (`boot-publish-changed-while-stopped`, `boot-publish-resume`). */
import { describe, it } from 'bun:test';
import should from 'should';
import type { ResolvedModelSet } from '../../../daemon/lib/account/layering.ts';
import { type LastRow, lastCatalog } from '../../../daemon/lib/models/last-row.ts';
import type { ModelCatalog } from '../../../daemon/lib/models/schema.ts';
import { builtInModelCatalogs } from './fixtures/built-ins.ts';

const { zai, openai } = builtInModelCatalogs() as Record<string, ModelCatalog>;
if (zai === undefined || openai === undefined) throw new Error('the fixture has no zai or openai catalog');
const best = zai.claude?.models[0];
if (best === undefined) throw new Error('the zai fixture has no models');

const naming = (declaredDefault: string) => ({ source: 'model-set', declaredDefault }) as unknown as ResolvedModelSet;
const ROW: LastRow = {
  kind: 'claude',
  modelCatalog: { id: 'zai', label: 'GLM', customIds: true },
  defaultModel: 'glm-9[1m]',
  models: [
    {
      id: 'glm-9[1m]',
      displayName: 'GLM-9',
      tier: 'best',
      context: 9,
      contextOwn: true,
      efforts: ['low'],
      available: true,
    },
    { id: best.id, tier: 'fast', context: 5, reasoning: true, defaultEffort: 'low', available: true },
    { id: 'found-here', displayName: 'found-here', efforts: [], available: true },
  ],
  launchEnv: { ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-9[1m]', ANTHROPIC_DEFAULT_SONNET_MODEL: 'of-a-profile' },
};

describe('lastCatalog', () => {
  it("should give the row's models, default and slots back in place of the built-in ones", () => {
    const noted = { ...zai, claude: { ...zai.claude, models: [{ ...best, note: 'A note' }] } } as ModelCatalog;

    const last = lastCatalog(noted, 'claude', ROW, undefined);

    should(last).match({ id: 'zai', label: 'GLM', customIds: true, docs: zai.docs, origin: 'built-in' });
    // A slot with a value no model has was a profile's, and one the row does not have was not pinned.
    should(last?.claude?.tiers).eql({ opus: 'glm-9[1m]', sonnet: 'glm-9[1m]' });
    should(last?.claude?.models).eql([
      { id: 'glm-9', suffix: '[1m]', label: 'GLM-9', tier: 'best', ownContext: 9, efforts: ['low'], default: true },
      {
        id: best.id,
        label: best.id,
        tier: 'fast',
        context: 5,
        reasoning: true,
        efforts: [],
        defaultEffort: 'low',
        default: false,
        note: 'A note',
      },
      { id: 'found-here', label: 'found-here', tier: undefined, efforts: [], default: false },
    ] as never);
  });

  it('should leave the catalog as it is when the row was not made from it, or it is not the built-in one', () => {
    const as = (row: LastRow | undefined, catalog: ModelCatalog = zai) =>
      lastCatalog(catalog, 'claude', row, undefined);

    should(lastCatalog(undefined, 'claude', ROW, undefined)).be.undefined();
    should(as(undefined)).equal(zai);
    should(as({ ...ROW, kind: 'codex' })).equal(zai);
    should(as({ ...ROW, modelCatalog: undefined })).equal(zai);
    should(as({ ...ROW, modelCatalog: { id: 'other', label: 'Other', customIds: false } })).equal(zai);
    should(as({ ...ROW, defaultModel: null })).equal(zai);
    should(as({ ...ROW, launchEnv: undefined })).equal(zai);
    should(as(ROW, openai)).equal(openai);
    for (const origin of ['published', 'file'] as const) {
      const other = { ...zai, origin };
      should(as(ROW, other)).equal(other);
    }
  });

  it('should need no slots of a row whose catalog pins none', () => {
    const row = {
      ...ROW,
      kind: 'codex',
      modelCatalog: { id: 'openai', label: 'OpenAI', customIds: false },
      launchEnv: undefined,
    } as LastRow;

    const half = lastCatalog(openai, 'codex', row, undefined)?.codex;

    should(half?.models.map(model => model.id)).eql(['glm-9', best.id, 'found-here']);
    should(half).not.have.property('tiers');
  });

  it('should give a slot back that only the published catalog pinned, unless the login sets it now', () => {
    const slot = (value: string, catalog: ModelCatalog = zai, loginEnv?: Record<string, string>) => {
      const row = { ...ROW, launchEnv: { ...ROW.launchEnv, CLAUDE_CODE_SUBAGENT_MODEL: value } };
      return lastCatalog(catalog, 'claude', row, undefined, loginEnv)?.claude?.tiers;
    };
    const plain = { ...zai, claude: { ...zai.claude, tiers: undefined } } as ModelCatalog;

    should(slot(best.id)).have.property('subagent', best.id);
    // A profile's: it is laid over the catalog's again if it still stands.
    should(slot('of-a-profile')).not.have.property('subagent');
    should(slot(best.id, zai, { CLAUDE_CODE_SUBAGENT_MODEL: 'glm-9' })).not.have.property('subagent');
    should(slot(best.id, plain)).eql({ opus: 'glm-9[1m]', subagent: best.id });
    should(lastCatalog(plain, 'claude', { ...ROW, launchEnv: {} }, undefined)?.claude?.tiers).be.undefined();
  });

  it('should leave a model the files name as fresh as they are: one only the built-in list has leaves the row out', () => {
    const release = { ...zai, claude: { ...zai.claude, models: [{ ...best, id: 'glm-10' }] } } as ModelCatalog;
    const named = (model: string) => lastCatalog(release, 'claude', ROW, naming(model));

    should(named('glm-10')).equal(release);
    // On the row's list, a slot of it, or no model of this company's.
    for (const model of [best.id, 'opus', 'claude-opus-5-5']) should(named(model)?.claude?.models).have.length(3);
    should(lastCatalog(release, 'claude', ROW, { source: 'harness-default' })?.claude?.models).have.length(3);
  });
});
