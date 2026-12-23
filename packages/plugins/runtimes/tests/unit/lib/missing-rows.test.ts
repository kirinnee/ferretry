import { describe, expect, test } from 'bun:test';
import { missingRows } from '../../../daemon/lib/service/missing-rows.ts';

type Rows = Parameters<typeof missingRows>[1];
/** A manifest of these rows: name, tool, and the catalog its models come from. */
const manifest = (...rows: [name: string, kind: string, catalog?: string][]): Rows =>
  ({
    runtimes: rows.map(([name]) => ({ name, id: `id-${name}` })),
    accounts: rows.map(([name, kind, catalog]) => ({
      id: `id-${name}`,
      kind,
      ...(catalog === undefined ? {} : { modelCatalog: { id: catalog } }),
    })),
  }) as never;

describe('missingRows', () => {
  const YOU = ['claude-you', 'claude', 'anthropic'] as const;
  test('a list with every runtime on its own tool is complete, whatever else would read differently now', () => {
    expect(missingRows(manifest([...YOU], ['old', 'codex']), manifest([...YOU]))).toBe('complete');
    expect(missingRows(manifest([...YOU]), manifest(['claude-you', 'claude']))).toBe('complete');
    expect(missingRows(undefined, manifest())).toBe('complete');
  });
  test('a runtime with no row, or with the row of another tool, is missing', () => {
    expect(missingRows(undefined, manifest([...YOU]))).toBe('missing');
    expect(missingRows(manifest([...YOU]), manifest([...YOU], ['deepseek', 'claude', 'deepseek']))).toBe('missing');
    expect(missingRows(manifest(['deepseek', 'codex', 'deepseek']), manifest(['deepseek', 'claude', 'deepseek']))).toBe(
      'missing',
    );
  });
  test('never at the price of the models of a runtime that has them', () => {
    const now = manifest([...YOU], ['deepseek', 'claude', 'deepseek']);
    expect(missingRows(now, manifest([...YOU], ['deepseek', 'claude'], ['zai', 'claude', 'zai']))).toBe('loses-models');
  });
  test('a row whose account is not there counts as no row', () => {
    expect(missingRows({ ...manifest([...YOU]), accounts: [] }, manifest([...YOU]))).toBe('missing');
  });
});
