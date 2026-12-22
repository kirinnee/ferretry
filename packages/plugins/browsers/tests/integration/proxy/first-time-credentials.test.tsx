/**
 * First-time credentialed proxy, end to end with nothing stubbed between the screen and the secret: the REAL Browser tab
 * (Settings), the REAL proxy tester, and the REAL kernel own-secret resolve under the REAL manifest permissions and config.
 * Only the far ends are stand-ins: a vault holding values, the config routes (a held write is not in effect until the owner
 * confirms it) and a probe that records the sign-in it is handed instead of dialling anything.
 *
 * The daemon reads a secret for a proxy only when the config IN EFFECT names it, for a test and a launch alike, so the screen
 * must not try an unsaved sign-in, and must keep what it filed for the held setting that will read it.
 */
import { describe, expect, it } from 'bun:test';
import { interact, mount, must } from '@ferretry/app/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { BrowserTab } from '../../../app/features/settings/browser-tab.tsx';
import { PROXY_SECRET_NAMES, type BrowserProxySetting } from '../../../contract/index.ts';
import { BrowserProxyTester, kernelProxyReader, readProxySecrets } from '../../../daemon/proxy/index.ts';
import type { ProxyProbe } from '../../../daemon/proxy/index.ts';
import manifest from '../../../manifest.ts';
import { recordingClient } from '../../support/app/client.ts';

const USER = 'synthetic-proxy-user-0101';
const PASS = 'synthetic-proxy-pass-0102';
const PROXY = 'http://proxy.example.test:8080';

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
  });
};
const click = async (element: Element | null, what: string): Promise<void> => {
  const target = must(element as HTMLElement | null, what);
  await interact(() => target.click());
  await settle();
};
const typeInto = async (element: Element | null, value: string): Promise<void> => {
  const field = must(element as HTMLInputElement | null, 'the field');
  await interact(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
};

/** The real Browsers permissions and config, with a stand-in daemon half that hands the test its `kernel.secrets`. */
async function world() {
  const vault: Record<string, string> = {};
  let secrets: Parameters<typeof kernelProxyReader>[0] | undefined;
  const plugin = implementDaemon(
    definePlugin({
      id: manifest.id,
      title: manifest.title,
      version: manifest.version,
      api: manifest.api,
      core: false,
      kinds: [],
      permissions: { secrets: manifest.permissions?.secrets ?? [] },
      data: { config: manifest.data.config },
    }),
    {
      build: ({ kernel }) => {
        secrets = kernel.secrets;
        return {};
      },
    },
  );
  const host = await testHost({ plugins: [plugin], config: { 'browsers.yaml': { mode: 'headless' } }, vault });
  if (secrets === undefined) throw new Error('the half was not built');
  const kernelSecrets = secrets;

  // What the daemon holds IN EFFECT, and the file as the owner sees it (a held write is on disk, not in effect).
  let inEffect: BrowserProxySetting | undefined;
  let onDisk = 'mode: headless\n';
  let held = false;
  let etag = 1;
  const signedInWith: { username: string; password: string }[] = [];
  const probe: ProxyProbe = {
    run: async request => {
      if (request.credentials !== undefined) signedInWith.push(request.credentials);
      return { ok: true, egressIp: '203.0.113.7' };
    },
  };
  const tester = new BrowserProxyTester({
    saved: async () => inEffect,
    secrets: async setting => await readProxySecrets(setting, kernelProxyReader(kernelSecrets), PROXY_SECRET_NAMES),
    probe,
    now: () => Date.now(),
  });
  const recorded = recordingClient(async (route, init) => {
    const body = init?.body as Record<string, unknown> | undefined;
    switch (route) {
      case 'GET /v1/config/file':
        return {
          path: 'browsers.yaml',
          exists: true,
          text: onDisk,
          etag: `etag-${String(etag)}`,
          state: held ? 'pending' : 'ok',
        };
      case 'PUT /v1/config/file':
        // Adding a `${secret:NAME}` reference waits for the owner: it is on disk, and names nothing yet.
        onDisk = String(body?.text);
        held = true;
        etag += 1;
        return { path: 'browsers.yaml', etag: `etag-${String(etag)}`, outcome: 'pending' };
      case 'GET /v1/config/status':
        return { directory: '/x', files: [], issues: [], pending: [{ path: 'browsers.yaml', etag: 'e', changes: [] }] };
      case 'GET /v1/browser/state':
        return { state: 'stopped' };
      case 'GET /v1/grants':
        return { capabilities: [{ capability: 'fleet', configure: true, configureRefusal: 'granted' }] };
      case 'GET /v1/secrets':
        return { health: 'ready', secrets: Object.keys(vault).map(name => ({ name })), names: Object.keys(vault) };
      case 'POST /v1/secrets':
        vault[String(body?.name)] = String(body?.value);
        return {};
      case 'DELETE /v1/secrets/:name':
        delete vault[String(init?.params?.name)];
        return {};
      case 'GET /v1/browser/identities':
        return { identities: [] };
      case 'POST /v1/browser/proxy/test':
        return await tester.test((body ?? {}) as never);
      default:
        return new Error(`no route ${route}`);
    }
  });
  return {
    host,
    vault,
    signedInWith,
    calls: recorded.calls,
    client: recorded.client,
    /** The owner confirms the held edit: it is now the file in effect, and its names resolve. */
    confirm: (): void => {
      held = false;
      inEffect = { url: PROXY, bypass: [], username: '${secret:PROXY_USER}', password: '${secret:PROXY_PASSWORD}' };
      host.setConfig('browsers.yaml', { mode: 'headless', proxy: inEffect });
    },
    savedText: () => onDisk,
  };
}

describe('first-time credentialed proxy setup, through the real screen and daemon wiring', () => {
  it('should store the values, save the proxy held, and let the saved proxy sign in once the owner confirms it', async () => {
    // Arrange
    const w = await world();
    const open = async () => {
      const view = await mount(<BrowserTab client={w.client} />);
      await settle();
      return view;
    };
    let view = await open();

    // Act: type the proxy, press Save and test
    await typeInto(view.container.querySelector('[data-browser-proxy-url]'), PROXY);
    await typeInto(view.container.querySelector('[data-browser-proxy-credential-value="username"]'), USER);
    await typeInto(view.container.querySelector('[data-browser-proxy-credential-value="password"]'), PASS);
    await click(view.container.querySelector('[data-browser-proxy-save-panel] [data-change-submit]'), 'Save and test');

    // Assert: stored once, saved, held, and NOT taken back (the held setting reads them), and no test was refused by the daemon
    expect(w.vault).toEqual({ PROXY_USER: USER, PROXY_PASSWORD: PASS });
    expect(w.calls.some(call => call.route === 'DELETE /v1/secrets/:name')).toBe(false);
    expect(w.calls.some(call => call.route === 'POST /v1/browser/proxy/test')).toBe(false);
    expect(w.savedText()).toContain('${secret:PROXY_USER}');
    expect(w.savedText()).not.toContain(USER);
    expect(view.container.querySelector('[data-setup-note="browser-proxy-held"]')?.textContent).toBe(
      'Not in effect yet: a change is waiting in this file, and your change waits with it. Confirm it in Settings › Files (or with `config confirm`), or take it out of the file and save again.',
    );
    expect(w.signedInWith).toEqual([]);

    // Act: the owner confirms, Settings is opened again, and Test proxy tries the saved proxy
    await view.unmount();
    w.confirm();
    view = await open();
    await click(view.container.querySelector('[data-browser-proxy-test]'), 'Test proxy');

    // Assert: the daemon read the names through the kernel and signed in with the stored values
    expect(w.signedInWith).toEqual([{ username: USER, password: PASS }]);
    expect(view.container.querySelector('[data-browser-proxy-test-egress]')?.textContent).toContain('203.0.113.7');
    await view.unmount();
    await w.host.stop();
  });

  it('should refuse the daemon-side test of a sign-in the saved settings do not name, whatever the screen did', async () => {
    // Arrange: the same real tester, asked directly for a draft whose names are not in effect
    const w = await world();

    // Act
    const result = (await await w.client.call('POST /v1/browser/proxy/test', {
      body: {
        proxy: { url: PROXY, bypass: [], username: '${secret:PROXY_USER}', password: '${secret:PROXY_PASSWORD}' },
      },
    })) as { reachable: boolean; errorClass?: string; message: string };

    // Assert
    expect(result.reachable).toBe(false);
    expect(result.errorClass).toBe('secret');
    expect(result.message).toContain('do not name it yet');
    expect(w.signedInWith).toEqual([]);
    await w.host.stop();
  });
});
