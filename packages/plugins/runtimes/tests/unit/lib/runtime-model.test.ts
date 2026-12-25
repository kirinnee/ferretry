/** "Start it on this model" when a runtime is added: what is refused, and when the choice must be written down. */
import { describe, expect, test } from 'bun:test';
import { type AccountModelDocument, parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import { starterModelsOf } from '../../../daemon/lib/models/catalog.ts';
import { type OwnSettings, modelProfileFor, unknownModelSentence } from '../../../daemon/lib/service/runtime-model.ts';
import { builtInModelCatalogs, builtInPresets } from './fixtures/built-ins.ts';

const SOURCES = { catalogs: builtInModelCatalogs(), presets: builtInPresets() };

describe('unknownModelSentence', () => {
  const claude = (model: string) => unknownModelSentence(model, 'me', 'claude', { store: 'host' }, SOURCES);

  test('takes the [1m] of a picker row on Claude’s own list, and no other ending', () => {
    expect(claude('claude-haiku-5-5')).toBeUndefined();
    expect(claude('claude-haiku-5-5[1m]')).toBeUndefined();
    expect(claude('claude-haiku-5-5[2m]')).toContain('is not a model me offers');
    expect(claude('claude-nobody-1[1m]')).toContain('is not a model me offers');
  });

  test('takes a model whose own list name carries the ending', () => {
    const list = SOURCES.catalogs.anthropic as never as { claude: { models: { id: string }[] } };
    const models = list.claude.models.map(entry =>
      entry.id === 'claude-haiku-5-5' ? { ...entry, suffix: '[1m]' } : entry,
    );
    const sources = {
      ...SOURCES,
      catalogs: { ...SOURCES.catalogs, anthropic: { ...list, claude: { ...list.claude, models } } },
    } as never;
    expect(unknownModelSentence('claude-haiku-5-5[1m]', 'me', 'claude', { store: 'host' }, sources)).toBeUndefined();
  });

  test('matches every other company’s names exactly', () => {
    expect(unknownModelSentence('gpt-6.1-sol', 'me', 'codex', { store: 'host' }, SOURCES)).toBeUndefined();
    expect(unknownModelSentence('gpt-6.1-sol[1m]', 'me', 'codex', { store: 'host' }, SOURCES)).toContain(
      'is not a model',
    );
    const glm = { store: 'environment', preset: 'zai-glm' } as const;
    expect(unknownModelSentence('glm-5.3', 'z', 'claude', glm, SOURCES)).toBeUndefined();
    expect(unknownModelSentence('glm-5.3[1m]', 'z', 'claude', glm, SOURCES)).toContain('is not a model');
  });
});

describe('modelProfileFor', () => {
  /** The model the shipped set holds: the default of Claude's own list. */
  const OPUS = starterModelsOf(SOURCES).claude as string;
  const model = (settings: boolean) =>
    parseAccountModel({
      version: 1,
      credentials: { me: { harness: 'claude', store: 'host' } },
      components: {
        modelSets: { 'ferretry-claude': { models: [OPUS], default: OPUS }, mine: { models: [OPUS], default: OPUS } },
        settings: { own: { harness: 'claude', document: { model: 'haiku' } } },
      },
      profiles: {
        shipped: { layers: ['modelSets/ferretry-claude', ...(settings ? ['settings/own'] : [])] },
        chosen: { layers: ['modelSets/mine', 'settings/own'] },
      },
      runtimes: { a: { credential: 'me', profile: 'shipped' } },
    } as unknown as AccountModelDocument);

  const BODIES = { own: { model: 'haiku' } };
  const made = (
    settings: boolean,
    profile: string,
    bodies?: Record<string, { model?: string }>,
    credential: OwnSettings['credential'] = { store: 'host' },
  ) =>
    modelProfileFor(model(settings), 'work', profile, OPUS, 'claude', undefined, {
      bodies,
      credential,
      sources: SOURCES,
    });

  test('writes the choice down where the person’s settings would come before the shipped set', () => {
    const written = { modelSet: { models: [OPUS], default: OPUS } };
    expect(made(true, 'shipped', BODIES)).toMatchObject(written);
    // Settings that could not be read may name a model as well.
    expect(made(true, 'shipped')).toMatchObject(written);
  });

  test('writes nothing where the profile starts on it already', () => {
    expect(made(false, 'shipped', BODIES)).toBeUndefined();
    expect(made(true, 'shipped', { own: {} })).toBeUndefined();
    expect(made(true, 'chosen', BODIES)).toBeUndefined();
    // On another company's key the person's Claude settings say nothing, so nothing extra is written there.
    expect(made(true, 'shipped', BODIES, { store: 'environment', preset: 'zai-glm' })).toBeUndefined();
  });
});
