import { expect } from 'bun:test';
import type { Page } from 'playwright-core';
import { swatchAttributes } from '@ferretry/app';
import { readStyleFile, readThemeCss } from '@ferretry/app/testing';

/** These scenes bypass the shell: apply its three theme axes and verify the palette's own background. */
export async function mcpScreenTheme(page: Page, theme: string): Promise<void> {
  const attributes = swatchAttributes(theme);
  const mode = attributes['data-mode'] === 'dark' ? 'dark' : 'light';
  const block = [...readThemeCss().matchAll(/([^{}]+)\{([^{}]*)\}/gu)].find(
    match =>
      match[1]?.includes(`[data-palette='${attributes['data-palette']}']`) &&
      match[1]?.includes(`[data-mode='${mode}']`),
  );
  const background =
    /--bg:\s*([^;]+);/u.exec(block?.[2] ?? '')?.[1] ??
    /--bg:\s*([^;]+);/u.exec(readStyleFile('tokens/base-palette.css'))?.[1];
  if (background === undefined) throw new Error(`The screen fixture has no palette background for ${theme}.`);
  const result = await page.evaluate(
    ({ attributes, background }) => {
      for (const [key, value] of Object.entries(attributes))
        if (key !== 'data-swatch') document.documentElement.setAttribute(key, value);
      document.documentElement.dataset.theme = attributes['data-swatch'];
      const reference = document.createElement('div');
      reference.style.backgroundColor = background;
      document.body.append(reference);
      const expected = getComputedStyle(reference).backgroundColor;
      reference.remove();
      return { expected, actual: getComputedStyle(document.body).backgroundColor };
    },
    { attributes, background },
  );
  expect(result.actual).toBe(result.expected);
}
