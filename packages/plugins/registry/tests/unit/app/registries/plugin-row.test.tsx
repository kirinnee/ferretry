import { expect, test } from 'bun:test';
import { interact, mount, noteClientDaemon, settleUntil } from '@ferretry/app/testing';
import { Suspense, type FunctionComponent } from 'react';
import half from '../../../../app/index.ts';
import manifest from '../../../../manifest.ts';
import { itemPreview, ownedRegistry, REGISTRY } from '../support/registry-views.ts';
import { click } from '../support/dom-form.ts';

test('the added plugin row opens the existing full-file review and sends only the plugin id until confirmation', async () => {
  const calls: { route: string; body: unknown }[] = [];
  const client = {
    call: async (route: string, init?: { body?: unknown }) => {
      calls.push({ route, body: init?.body });
      if (route === 'GET /v1/registries')
        return {
          publisher: `fy_daemon_${'A'.repeat(43)}`,
          defaultRegistryId: REGISTRY,
          registries: [ownedRegistry({ role: 'default', items: [] })],
        };
      if (route === 'POST /v1/registries/:id/items/preview')
        return itemPreview({
          kind: 'plugin',
          name: 'standup',
          location: 'Approved plugin standup',
          summary: 'A small greeting',
          review: [{ label: 'daemon/index.ts', text: 'export default { greeting: "Hello" };', document: true }],
          warnings: [{ code: 'code-plugin', text: 'This plugin is code that runs with this machine’s full rights.' }],
        });
      throw new Error(`Unexpected mutation: ${route}`);
    },
  } as never;
  noteClientDaemon(client, 'alpha');
  expect(manifest.ui.panels.some(panel => panel.slot === 'plugin-host.row' && panel.id === 'plugin-row')).toBe(true);
  const built = half.build!({ manifest: half.manifest, client });
  const Row = built.panels!['plugin-row'] as unknown as FunctionComponent<Record<string, unknown>>;
  const view = await mount(
    <Suspense fallback={null}>
      <Row pluginId="standup" />
    </Suspense>,
  );
  try {
    await settleUntil(
      () => view.container.querySelector('[aria-label="Add standup to a registry"]') !== null,
      'plugin row action',
      interact,
    );
    await click(view.container.querySelector('[aria-label="Add standup to a registry"]'));
    await settleUntil(
      () => document.querySelector('[data-registry-preview]') !== null,
      'existing preview sheet',
      interact,
    );
    await click(document.querySelector('[data-registry-preview]'));
    await settleUntil(
      () => document.querySelector('[data-registry-preview-block]') !== null,
      'full file review',
      interact,
    );
    expect(document.body.textContent).toContain('export default { greeting: "Hello" };');
    expect(document.querySelector('[data-review-file="daemon/index.ts"] pre')).not.toBeNull();
    expect(document.querySelector('[data-registry-sheet-footer="add"] [data-registry-add]')).not.toBeNull();
    expect(document.body.textContent).toContain('full rights');
    expect(calls.filter(call => call.route.startsWith('POST'))).toEqual([
      { route: 'POST /v1/registries/:id/items/preview', body: { source: { kind: 'plugin', plugin: 'standup' } } },
    ]);
  } finally {
    await view.unmount();
  }
});
