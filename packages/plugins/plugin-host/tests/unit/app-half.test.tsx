import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import app from '../../app/index.ts';
import manifest from '../../manifest.ts';

describe("Plugin Host's app half", () => {
  test('the manifest declares the Settings › Plugins tab, filed under This machine', () => {
    expect(manifest.ui?.settings).toEqual([
      { id: 'plugins', icon: 'plug-zap', group: 'machine', label: 'Plugins', order: 63 },
    ]);
  });

  test('builds that one tab, and the tab draws nothing outside a machine view', () => {
    const built = app.build?.({ client: {} as PluginClient } as never) as unknown as {
      settings: { plugins: () => unknown };
    };
    expect(Object.keys(built.settings)).toEqual(['plugins']);
    expect(renderToStaticMarkup(createElement(built.settings.plugins as never))).toBe('');
  });
});
