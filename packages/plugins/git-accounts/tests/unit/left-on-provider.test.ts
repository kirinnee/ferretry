import { describe, expect, test } from 'bun:test';
import { GitAccountRemovedSchema } from '../../contract/index.ts';
import { fitLeftOnProvider, LEFT_ENTRY_MAX, LEFT_LIST_MAX } from '../../daemon/lib/left-on-provider.ts';

const fits = (entries: readonly string[]) =>
  GitAccountRemovedSchema.shape.keysLeftOnProvider.safeParse(entries).success;

describe('fitLeftOnProvider', () => {
  test('short lists pass through untouched', () => {
    expect(fitLeftOnProvider(['a', 'b'])).toEqual(['a', 'b']);
  });

  test('a very long entry is cut to the schema limit and says it was cut', () => {
    const [cut] = fitLeftOnProvider([`webhook github.com/${'o'.repeat(400)}/${'r'.repeat(400)}/settings/hooks`]);
    expect(Array.from(cut ?? '').length).toBe(LEFT_ENTRY_MAX);
    expect(cut?.endsWith('…')).toBe(true);
    expect(cut?.startsWith('webhook github.com/')).toBe(true);
  });

  test('a cut never splits a surrogate pair', () => {
    const [cut] = fitLeftOnProvider(['😀'.repeat(300)]);
    expect(Array.from(cut ?? '').length).toBe(LEFT_ENTRY_MAX);
    expect(cut).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  test('more than 64 entries keep the first 63 and end with "+N more"', () => {
    const many = Array.from({ length: 150 }, (_, i) => `hook ${i}`);
    const fitted = fitLeftOnProvider(many);
    expect(fitted).toHaveLength(LEFT_LIST_MAX);
    expect(fitted.slice(0, 63)).toEqual(many.slice(0, 63));
    expect(fitted.at(-1)).toBe('+87 more');
    expect(fits(fitted)).toBe(true);
  });

  test('exactly 64 entries are all kept', () => {
    const exact = Array.from({ length: 64 }, (_, i) => `hook ${i}`);
    expect(fitLeftOnProvider(exact)).toEqual(exact);
  });

  test('empty entries are dropped so the answer still parses', () => {
    expect(fitLeftOnProvider(['', '  ', 'x'])).toEqual(['x']);
  });
});
