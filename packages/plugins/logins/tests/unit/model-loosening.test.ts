import { describe, expect, test } from 'bun:test';
import { modelCatalogLoosens } from '../../contract/index.ts';
import { HALVES } from '../../contract/model-loosening.ts';
import { ModelCatalogFileSchema } from '../../contract/wire.ts';

const file = (half: 'claude' | 'codex', model: { context?: number; ownContext?: number; id?: string }) =>
  ModelCatalogFileSchema.parse({
    label: 'M',
    docs: 'https://example.com/models',
    verified: '2026-01-01',
    [half]: { models: [{ id: model.id ?? 'm', label: 'M', tier: 'best', ...model }] },
  });

describe('modelCatalogLoosens: an own window above the list is a loosening', () => {
  test('no own number loosens nothing', () => {
    expect(modelCatalogLoosens(undefined, file('claude', { context: 200_000 }))).toEqual([]);
  });

  test('an own number at or below the list loosens nothing, from nothing or from another own number', () => {
    expect(modelCatalogLoosens(undefined, file('claude', { context: 200_000, ownContext: 200_000 }))).toEqual([]);
    const before = file('claude', { context: 200_000, ownContext: 100_000 });
    expect(modelCatalogLoosens(before, file('claude', { context: 200_000, ownContext: 150_000 }))).toEqual([]);
  });

  test('an own number above the list is held, new or raised', () => {
    const raised = file('claude', { context: 200_000, ownContext: 900_000 });
    expect(modelCatalogLoosens(undefined, raised)).toEqual([
      'claude model "m"\'s own context window is 900000 tokens, above the 200000 the list allows',
    ]);
    expect(modelCatalogLoosens(file('claude', { context: 200_000, ownContext: 150_000 }), raised)).toHaveLength(1);
    expect(
      modelCatalogLoosens(
        file('claude', { context: 200_000, ownContext: 900_000 }),
        file('claude', { context: 200_000, ownContext: 950_000 }),
      ),
    ).toHaveLength(1);
  });

  test('lowering applies at once, even while still above the list; an unchanged number is no change', () => {
    const was = file('claude', { context: 200_000, ownContext: 900_000 });
    expect(modelCatalogLoosens(was, file('claude', { context: 200_000, ownContext: 500_000 }))).toEqual([]);
    expect(modelCatalogLoosens(was, was)).toEqual([]);
    expect(modelCatalogLoosens(was, file('claude', { context: 200_000 }))).toEqual([]);
  });

  test('a model is matched by id: another model’s old number does not excuse this one', () => {
    const before = file('claude', { id: 'a', context: 200_000, ownContext: 900_000 });
    expect(
      modelCatalogLoosens(before, file('claude', { id: 'b', context: 200_000, ownContext: 900_000 })),
    ).toHaveLength(1);
  });

  test('Codex lets a conversation use 95 %: an own number between the usable part and the full window is held', () => {
    expect(modelCatalogLoosens(undefined, file('codex', { context: 500_000, ownContext: 475_000 }))).toEqual([]);
    expect(modelCatalogLoosens(undefined, file('codex', { context: 500_000, ownContext: 500_000 }))).toEqual([
      'codex model "m"\'s own context window is 500000 tokens, above the 475000 the list allows',
    ]);
  });

  test('a model whose entry lists no window has nothing to stay under: any own number is held', () => {
    expect(modelCatalogLoosens(undefined, file('claude', { ownContext: 1000 }))).toEqual([
      'claude model "m"\'s own context window is 1000 tokens, above any window the list states',
    ]);
  });
});

describe('HALVES: every half the schema has is judged', () => {
  test('is exactly the schema’s optional catalog halves, so a seventh half cannot escape the check', () => {
    const shape = ModelCatalogFileSchema.shape;
    const half = shape.claude.def.innerType;
    const inSchema: string[] = Object.keys(shape).filter(key => {
      const entry = shape[key as keyof typeof shape] as { def?: { innerType?: unknown } };
      return entry.def?.innerType === half;
    });
    expect(inSchema.sort()).toEqual([...HALVES].sort());
  });
});
