import { createRoot } from 'react-dom/client';
import { ProxyTab } from '../../../../app/features/proxy-tab.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const missing = params.get('signIn') === 'missing';
const status = {
  machine: { via: 'home', onDown: 'stop', scope: ['ferrets'] },
  pool: [
    {
      name: 'home',
      url: 'http://proxy.example:8080',
      scheme: 'http',
      signsIn: true,
      usable: !missing,
      ...(missing ? { problem: 'Sign-in needed' } : {}),
    },
  ],
  workers: [
    { id: `fy_device_id_${'a'.repeat(22)}`, name: 'Mac mini (home)', approved: ['home'] },
    { id: `fy_device_id_${'b'.repeat(22)}`, name: 'W'.repeat(64), approved: [] },
  ],
};
const client = {
  call: async (route: string) => {
    if (route === 'GET /v1/proxies') return status;
    if (route === 'GET /v1/secrets')
      return {
        v: 1,
        health: 'ready',
        secrets: [
          {
            name: 'PROXY_POOL_HOME_USER',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            everyTerminal: true,
          },
          {
            name: 'PROXY_POOL_HOME_PASS',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        references: [
          { name: 'PROXY_POOL_HOME_PASS', origin: 'vault.yaml secretEnvironment.PROXY_PASSWORD', resolved: true },
        ],
      };
    if (route === 'GET /v1/config/file')
      return {
        text: 'pool:\n  home:\n    url: http://proxy.example:8080\n    username: ${secret:PROXY_POOL_HOME_USER}\n    password: ${secret:PROXY_POOL_HOME_PASS}\n',
        etag: 'fixture',
        state: 'ok',
      };
    if (route === 'GET /v1/grants')
      return { capabilities: [{ capability: 'fleet', configure: true, configureRefusal: 'granted' }] };
    return {};
  },
};
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-[720px] p-4">
      <ProxyTab client={client as never} />
    </div>,
  );
