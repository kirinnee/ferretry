import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import app from '../../app/index.ts';
import manifest from '../../manifest.ts';

describe("Plugin Host's app half", () => {
  test('the manifest has NO settings tab of its own (the list is gone) and offers two parts of the kernel\u2019s Plugins page', () => {
    expect((manifest.ui as { readonly settings?: unknown } | undefined)?.settings).toBeUndefined();
    expect(manifest.ui?.panels).toEqual([
      { slot: 'plugins.more', id: 'added-by-you', order: 10 },
      { slot: 'plugins.notice', id: 'list-notice', order: 10 },
    ]);
  });

  test('builds those two panels, and each draws nothing outside a machine view', () => {
    const built = app.build?.({ client: {} as PluginClient } as never) as unknown as {
      panels: Record<string, unknown>;
      settings?: unknown;
    };
    expect(Object.keys(built.panels).sort()).toEqual(['added-by-you', 'list-notice']);
    expect(built.settings).toBeUndefined();
    for (const panel of Object.values(built.panels))
      expect(renderToStaticMarkup(createElement(panel as never))).toBe('');
  });
});
