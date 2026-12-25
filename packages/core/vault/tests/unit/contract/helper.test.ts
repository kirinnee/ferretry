import { describe, expect, test } from 'bun:test';
import { type HelperLookup, helperOf, NOT_YOUR_HELPER } from '../../../contract/index.ts';

/** Who a lead may name: only a live helper it leads. Everything else is the same sentence. */
function lookup(
  over: {
    resolves?: Awaited<ReturnType<HelperLookup['resolve']>>;
    may?: boolean;
    record?: { state?: string } | undefined;
    throws?: boolean;
  } = {},
): HelperLookup {
  return {
    resolve: async () => {
      if (over.throws === true) throw new Error('down');
      return over.resolves ?? { kind: 'ferret', id: 'helper-1' };
    },
    get: async () => ('record' in over ? over.record : {}),
    mayTouch: () => over.may ?? true,
  };
}

describe('helperOf', () => {
  test('a helper the caller leads that still runs is the one named', async () => {
    expect(await helperOf(lookup(), 'lead-1', 'Willow')).toEqual({ ok: true, helper: 'helper-1' });
  });

  test("a helper of a helper (any depth) is the caller's too: the lineage decides", async () => {
    expect(await helperOf(lookup({ may: true }), 'lead-1', 'Pine')).toEqual({ ok: true, helper: 'helper-1' });
  });

  test("a stranger and the caller's own lead (the lineage says no) are refused", async () => {
    expect(await helperOf(lookup({ may: false }), 'lead-1', 'Stranger')).toEqual({
      ok: false,
      sentence: NOT_YOUR_HELPER,
    });
  });

  test('the caller itself is not a helper: own place is asked for by leaving the name out', async () => {
    expect(await helperOf(lookup({ resolves: { kind: 'ferret', id: 'lead-1' } }), 'lead-1', 'me')).toEqual({
      ok: false,
      sentence: NOT_YOUR_HELPER,
    });
  });

  test('a helper that has ended, or one that cannot be read, is refused', async () => {
    expect(await helperOf(lookup({ record: { state: 'stopped' } }), 'lead-1', 'Gone')).toEqual({
      ok: false,
      sentence: NOT_YOUR_HELPER,
    });
    expect(await helperOf(lookup({ record: undefined }), 'lead-1', 'Gone')).toEqual({
      ok: false,
      sentence: NOT_YOUR_HELPER,
    });
  });

  test('an unknown or ambiguous name, and a lineage that cannot be read, are refused with the same sentence', async () => {
    expect(await helperOf(lookup({ resolves: { kind: 'unknown' } }), 'lead-1', 'nobody')).toEqual({
      ok: false,
      sentence: NOT_YOUR_HELPER,
    });
    expect(await helperOf(lookup({ resolves: { kind: 'ambiguous', message: 'two ferrets' } }), 'lead-1', 'x')).toEqual({
      ok: false,
      sentence: NOT_YOUR_HELPER,
    });
    expect(await helperOf(lookup({ throws: true }), 'lead-1', 'x')).toEqual({ ok: false, sentence: NOT_YOUR_HELPER });
  });

  test('the sentence names no other ferret', () => {
    expect(NOT_YOUR_HELPER).not.toMatch(/helper-1|lead-1/u);
  });
});
