import { describe, expect, test } from 'bun:test';
import {
  implementApp,
  type AppImplementation,
  type PluginClient,
  type PanelProps,
  type RendererProps,
  type ScreenProps,
} from '@ferretry/kernel/manifest';
import { buildClientHalf, createPortClient } from '../../../src/plugin-kit/index.ts';
import { surface } from '../client/fixtures.ts';

describe('one half builder for the app and the frame', () => {
  test('the same implementation builds over either client and retains all four view kinds', async () => {
    // Arrange
    const manifest = surface('notes').manifest;
    const half = implementApp(manifest, {
      build: ({ client }) => ({
        screens: {
          list: ({ params }: ScreenProps) => client.call('GET /v1/notes/list', { query: { name: params.name ?? '' } }),
        },
        panels: { side: ({ subject }: PanelProps) => subject ?? 'empty' },
        settings: { preferences: () => 'settings' },
        renderers: { 'reference:notes': ({ value }: RendererProps) => value },
      }),
    });
    const calls: unknown[] = [];
    const local: PluginClient = {
      call: async <T>(_route: string, init?: Parameters<PluginClient['call']>[1]) => {
        calls.push(init);
        return 'local' as T;
      },
      subscribe: () => () => undefined,
    };
    const frame = createPortClient(message => calls.push(message));
    // Act
    const app = buildClientHalf(half, manifest, local);
    const fetched = buildClientHalf(half, manifest, frame.client);
    // Assert
    if (app.kind !== 'built' || fetched.kind !== 'built') throw new Error('half did not build');
    expect(await app.screens.list?.({ params: { name: 'App' } })).toBe('local');
    const answer = fetched.screens.list?.({ params: { name: 'Frame' } });
    frame.receive({ kind: 'response', id: 0, status: 200, body: 'remote' });
    expect(await answer).toBe('remote');
    for (const built of [app, fetched]) {
      expect(built.panels.side?.({ subject: 'ferret-1' })).toBe('ferret-1');
      expect(built.settings.preferences?.({})).toBe('settings');
      expect(built.renderers['reference:notes']?.({ value: 'row-2' })).toBe('row-2');
    }
    expect(calls).toEqual([
      { query: { name: 'App' } },
      { kind: 'request', id: 0, method: 'GET', path: '/v1/notes/list', query: { name: 'Frame' } },
    ]);
    frame.close();
  });

  test('missing, skeleton and build-less halves remain skeletons without calling plugin code', () => {
    const manifest = surface('notes').manifest;
    const client: PluginClient = { call: async <T>() => null as T, subscribe: () => () => undefined };
    for (const half of [
      undefined,
      { half: 'app' as const, manifest },
      {
        half: 'app' as const,
        manifest,
        skeleton: true as const,
        build: () => {
          throw new Error('not built');
        },
      },
    ])
      expect(buildClientHalf(half, manifest, client)).toEqual({ kind: 'skeleton' });
  });

  test.each([new Error('broken'), 'reason'])('a failed build is isolated (%s)', error => {
    const manifest = surface('notes').manifest;
    const half: AppImplementation = {
      half: 'app',
      manifest,
      build: () => {
        throw error;
      },
    };
    const client: PluginClient = { call: async <T>() => null as T, subscribe: () => () => undefined };
    expect(buildClientHalf(half, manifest, client)).toEqual({
      kind: 'failed',
      reason: error instanceof Error ? error.message : error,
    });
    expect(buildClientHalf(implementApp(manifest, { build: () => ({}) }), manifest, client)).toEqual({
      kind: 'built',
      screens: {},
      panels: {},
      settings: {},
      renderers: {},
    });
  });
});

describe('the P3 hook suppliers of a half', () => {
  const manifest = surface('notes').manifest;
  const build = (hooks: unknown) =>
    buildClientHalf(
      {
        half: 'app',
        manifest,
        build: () => ({ screens: {}, panels: {}, settings: {}, renderers: {}, hooks }),
      } as never,
      manifest,
      { call: async () => undefined as never, subscribe: () => () => undefined },
    );

  test('only functions under the two known names are kept', () => {
    const tidy = (text: string) => [{ kind: 'text', text }];
    const open = () => undefined;
    const built = build({
      postProcessing: { tidy, bad: 'not a function' },
      contextMenus: { open },
      overlays: { cat: open },
      layouts: { x: open },
    });
    if (built.kind !== 'built') throw new Error('half did not build');
    expect(built.hooks).toEqual({ postProcessing: { tidy }, contextMenus: { open }, overlays: { cat: open } });
  });

  test('a half with no hooks has none, and sections that are not objects supply none', () => {
    for (const given of [undefined, null, 'x']) {
      const built = build(given);
      if (built.kind !== 'built') throw new Error('half did not build');
      expect(built.hooks).toBeUndefined();
    }
    const odd = build({ postProcessing: 'x', contextMenus: null });
    if (odd.kind !== 'built') throw new Error('half did not build');
    expect(odd.hooks).toEqual({ postProcessing: {}, contextMenus: {}, overlays: {} });
  });
});
