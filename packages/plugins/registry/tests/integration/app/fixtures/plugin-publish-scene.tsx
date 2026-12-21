/** Actual Settings rows and Registry's existing sheet, with one fake approved plugin and no network. */
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { PluginsSettings } from '@ferretry/app';
import { RouterProvider } from '@ferretry/app/testing/router';
import { PluginPublishRow } from '../../../../app/views/plugin-row.tsx';
import type { RegistryClient } from '../../../../app/lib/registry-client.ts';
import { itemPreview, ownedRegistry, REGISTRY } from '../../../unit/app/support/registry-views.ts';

document.documentElement.dataset.theme = new URLSearchParams(location.search).get('theme') ?? 'studio-light';
const publisher = `fy_daemon_${'A'.repeat(43)}`;
const preview = itemPreview({
  kind: 'plugin',
  name: 'standup',
  summary: 'A quiet daily greeting',
  location: 'Approved plugin standup',
  review: [
    {
      label: 'Code that runs on your machine',
      text: 'This plugin is code that runs with this machine’s full rights, including access to your files and secret store.',
      document: false,
    },
    {
      label: 'manifest.ts',
      text: "export default { id: 'standup', version: '1.0.0', describe: 'A quiet daily greeting' };",
      document: true,
    },
    {
      label: 'daemon/index.ts',
      text: "export default { routes: { 'GET /v1/standup/hello': () => ({ json: { hello: 'Good morning' } }) } };",
      document: true,
    },
    {
      label: 'readme.md',
      text: '# Standup\nA daily greeting.\nExample folder: /home/demo/projects/standup\nKeep a token in the secret store by name.\n',
      document: true,
    },
  ],
  warnings: [
    {
      code: 'code-plugin',
      text: 'This plugin is code that runs with this machine’s full rights, including access to your files and secret store.',
    },
    { code: 'personal-path', text: 'readme.md:3 names a person’s folder. Review it before sharing.' },
    {
      code: 'possible-secret',
      text: 'readme.md:4 mentions a secret or credential. Check that it carries no private value.',
    },
  ],
  problems: [{ subject: '.env', reason: 'Dotfiles stay on this machine.' }],
});
const own: RegistryClient = {
  request: async (path, schema, init) => {
    if (path === '/v1/registries')
      return schema.parse({
        publisher,
        defaultRegistryId: REGISTRY,
        registries: [ownedRegistry({ role: 'default', name: 'Team', publisherName: 'Demo machine', items: [] })],
      });
    if (path.endsWith('/items/preview')) return schema.parse(preview);
    throw new Error(`A preview does not mutate: ${init?.method ?? 'GET'} ${path}`);
  },
};
const snapshot = {
  status: 'ready',
  signedAt: '2026-12-20T12:00:00.000Z',
  plugins: [
    {
      entry: { id: 'standup', version: '1.0.0', origin: 'added', state: 'running' },
      resolution: { kind: 'no-client' },
    },
    {
      entry: { id: 'notes', version: '5.0.0', origin: 'in-tree', state: 'running' },
      resolution: { kind: 'no-client' },
    },
  ],
};
const noSubscription = () => () => {};
const paired = { daemons: [] };
const shell = {
  runtime: {
    uiHidden: () => false,
    surfaces: [],
    appHook: () => undefined,
    subscribe: noSubscription,
    version: () => 0,
    loading: { subscribe: noSubscription, version: () => 0, loaderOf: () => ({ snapshot }) },
    daemons: { subscribe: noSubscription, snapshot: () => paired },
  },
  views: { screens: new Map() },
  routes: { href: () => undefined },
};
function Scene() {
  useEffect(() => {
    document.documentElement.dataset.sceneReady = '1';
  }, []);
  return (
    <RouterProvider shell={shell as never}>
      <main className="mx-auto flex w-full max-w-5xl flex-col gap-md p-panel">
        <div className="flex flex-col gap-xs">
          <h1 className="m-0 text-title font-semibold text-fg">Plugins</h1>
          <p className="m-0 text-cell text-muted">The plugins this machine runs, and the source you approved.</p>
        </div>
        <PluginsSettings daemon="demo" rowSlot={id => <PluginPublishRow own={own} daemon="demo" id={id} />} />
      </main>
    </RouterProvider>
  );
}
const root = document.getElementById('root');
if (root === null) throw new Error('No scene root');
createRoot(root).render(<Scene />);
