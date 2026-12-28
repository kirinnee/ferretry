import { expect, test } from 'bun:test';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import tailwindConfig from '../../../tailwind.config.ts';

/** A class Tailwind does not know is left out without a word, and a button of 28 px is then as small as its icon. */
test('`size-control` makes a square as high as every other control', async () => {
  const config = { ...tailwindConfig, content: [{ raw: 'size-control h-control', extension: 'html' }] };
  const { css } = await postcss([tailwindcss(config)]).process('@tailwind utilities;', { from: undefined });
  const rules = css.replace(/\s+/gu, ' ');
  expect(rules).toContain('.h-control { height: var(--control-h) }');
  expect(rules).toContain('.size-control { width: var(--control-h); height: var(--control-h) }');
});
