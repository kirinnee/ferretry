/**
 * THE BOX THE MCP APP HOST REPLACES, in real Chromium: while the host is fetched, the row holds a placeholder in the host's own
 * box (`.fy-mcp-app` and its one-line marker), so when the host arrives the row does not move. Measured at a phone (390) and a
 * desktop (1280): the placeholder is as tall and as wide as the host's loading box, and the marker line is one line either way.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';
import { McpAppPlaceholder } from '../../../app/render/mcp-app-mount.tsx';

setDefaultTimeout(60_000);

const css = readFileSync(resolve(import.meta.dir, '../../../app/render/mcp-app.css'), 'utf8');
/** The host's loading box, as `McpAppHost` draws it before the frame: the marker line with the app's name in it. */
const HOST_LOADING = `<div class="fy-mcp-app" data-mcp-app="frame" data-prefers-border="false"><p class="fy-mcp-app__marker">Interactive app from files</p></div>`;

let browser: Browser;
beforeAll(async () => {
  browser = await sharedChromium();
});

const boxes = async (width: number): Promise<{ placeholder: DOMRect; host: DOMRect }> => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  try {
    await page.setContent(
      `<!doctype html><style>body{margin:0;font:16px/1.5 sans-serif}${css}</style><section id="a">${renderToStaticMarkup(<McpAppPlaceholder />)}</section><section id="b">${HOST_LOADING}</section>`,
    );
    return await page.evaluate(() => ({
      placeholder: document.querySelector('#a .fy-mcp-app')!.getBoundingClientRect().toJSON(),
      host: document.querySelector('#b .fy-mcp-app')!.getBoundingClientRect().toJSON(),
    }));
  } finally {
    await page.close();
  }
};

describe('the placeholder where the MCP App host will be', () => {
  for (const width of [390, 1280]) {
    test(`is the host's loading box, same height and width, at ${width}`, async () => {
      const { placeholder, host } = await boxes(width);
      expect(placeholder.height).toBeGreaterThan(0);
      expect(placeholder.height).toBe(host.height);
      expect(placeholder.width).toBe(host.width);
    });
  }
});
