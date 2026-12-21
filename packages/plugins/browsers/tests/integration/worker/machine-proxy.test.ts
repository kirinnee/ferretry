import { expect, test } from 'bun:test';
import { testHost, owner } from '@ferretry/kernel/testing';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { RemoteOpenOptions, RemoteProcess } from '@ferretry/plugin-remotes/contract';
import daemon from '../../../daemon/index.ts';
import { processWorkers } from '../../support/process-workers.ts';

/** The real daemon composition and launcher; only the remote browser program is a loopback scripted process. */
for (const selection of ['inherit', 'own', 'direct'] as const)
  test(`the production daemon routes ${selection} and retires only inherited worker browsers`, async () => {
    // Arrange
    const far = processWorkers(new URL('./fixtures/fake-worker.mjs', import.meta.url));
    const children: import('@ferretry/kernel/contract').ChildHandle[] = [];
    const launches: { proxy: unknown }[] = [];
    let selected: string | undefined;
    let revision = 0;
    let changed: (() => void) | undefined;
    let resolved = 0;
    let closed = 0;
    const host = await testHost({
      plugins: [daemon],
      fakes: { gate: new FakeGate(), vault: new FakeVault() },
      config: {
        'browsers.yaml': {
          ...(selection === 'inherit' ? {} : { proxy: { url: 'http://own.example:8080', bypass: [] } }),
          identities: { agent: { machine: 'worker', ...(selection === 'direct' ? { proxyDirect: true } : {}) } },
        },
      },
      uses: {
        ferrets: { get: async () => ({ name: 'fixture' }) },
        proxies: {
          machine: () => ({ via: selected === undefined ? 'off' : 'home', onDown: 'stop', scope: ['ferrets'] }),
          onWorkerProxyChange: (listener: () => void) => {
            changed = listener;
            return () => {
              changed = undefined;
            };
          },
          workerProxy: async () => {
            resolved++;
            const before = revision;
            return {
              onDown: 'stop',
              valid: () => before === revision,
              ...(selected === undefined ? {} : { proxy: { name: 'home', scheme: 'http', url: selected } }),
            };
          },
        },
        remotes: {
          state: () => 'online',
          open: async (_machine: string, _kind: string, text: string, options?: RemoteOpenOptions) => {
            launches.push(JSON.parse(text));
            const child = far.start(['ready'], { PATH: process.env.PATH ?? '' });
            children.push(child);
            const remote: RemoteProcess = {
              output: child.stdout,
              write: value => child.write(value),
              close: () => {
                closed++;
                child.kill('SIGTERM');
              },
              ended: child.exited.then(code => ({ code, sentence: 'the fixture ended' })),
            };
            options?.started?.(remote);
            return { ok: true, process: remote };
          },
        },
      },
    });
    try {
      // Act: a normal browser-only worker with the switch off needs no acknowledgment or proxy offer.
      const direct = await host.request('POST', '/v1/ferrets/f1/browser', { body: { action: 'start' }, as: owner() });
      // Assert
      expect(direct.status).toBe(200);
      if (selection === 'own') expect(launches[0]?.proxy).toMatchObject({ url: 'http://own.example:8080' });
      else expect(launches[0]?.proxy).toBeNull();
      expect(resolved).toBe(selection === 'inherit' ? 1 : 0);
      expect(changed).toBeDefined();
      // Act: changing the actual subscribed machine choice ends the inherited process.
      selected = 'http://proxy.example:8080';
      revision++;
      changed?.();
      if (selection !== 'inherit') {
        await Promise.resolve();
        expect(closed).toBe(0);
        return;
      }
      await children[0]?.exited;
      const until = Date.now() + 5000;
      while (
        (await host.request('GET', '/v1/ferrets/f1/browser', { as: owner() })).json<{ state: string }>().state ===
          'running' &&
        Date.now() < until
      )
        await Bun.sleep(10);
      expect(closed).toBeGreaterThan(0);
      const throughProxy = await host.request('POST', '/v1/ferrets/f1/browser', {
        body: { action: 'start' },
        as: owner(),
      });
      // Assert: the second launch carries its own decided proxy, not standing worker state.
      expect(throughProxy.status).toBe(200);
      expect(launches[1]?.proxy).toMatchObject({ url: selected, onDown: 'stop' });
      expect(resolved).toBe(2);
    } finally {
      await host.stop();
      for (const child of children) {
        child.kill('SIGTERM');
        await child.exited;
      }
    }
  }, 30_000);

for (const machine of ['local', 'worker'])
  test(`a configured-on but unavailable Proxies provider refuses the production ${machine} launch`, async () => {
    // Arrange: the kernel's optional handle says configured on; its damaged/failed provider has no live port.
    const { implementDaemon } = await import('@ferretry/kernel/manifest');
    const { buildBrowsers } = await import('../../../daemon/index.ts');
    const oldChrome = process.env.FY_CHROME_BIN;
    const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const root = await mkdtemp(tmpdir() + '/fy-proxy-refusal-');
    await writeFile(root + '/google-chrome', '#!/bin/sh\nexit 99\n', { mode: 0o755 });
    process.env.FY_CHROME_BIN = root + '/google-chrome'; // Precondition only: refusal precedes execution.
    let opened = 0;
    const half = implementDaemon(daemon.manifest, {
      build: ctx =>
        buildBrowsers({ ...ctx, uses: { ...ctx.uses, proxies: { enabled: () => true, current: () => undefined } } }),
    });
    const host = await testHost({
      plugins: [half],
      fakes: { gate: new FakeGate(), vault: new FakeVault() },
      config: { 'browsers.yaml': { identities: { agent: { machine } } } },
      uses: {
        ferrets: { get: async () => ({ name: 'fixture' }) },
        remotes: {
          state: () => 'online',
          open: async () => {
            opened++;
            throw new Error('must not open');
          },
        },
      },
    });
    try {
      // Act
      const result = await host.request('POST', '/v1/ferrets/f1/browser', { body: { action: 'start' }, as: owner() });
      // Assert
      expect(result.status).not.toBe(200);
      expect(result.body).toContain('Proxies is enabled but is not serving');
      expect(result.body).toContain('will not go direct');
      expect(opened).toBe(0);
    } finally {
      await host.stop();
      await rm(root, { recursive: true, force: true });
      if (oldChrome === undefined) delete process.env.FY_CHROME_BIN;
      else process.env.FY_CHROME_BIN = oldChrome;
    }
  });

for (const selection of ['own', 'inherited'] as const)
  test(`the production ${selection} credential transfer refuses a failed immediate Gate append`, async () => {
    // Arrange
    const { fakeProxy } = await import('@ferretry/plugin-proxies/contract/testing');
    const gate = new FakeGate();
    gate.auditNow = async () => {
      throw new Error('audit append failed');
    };
    let sent = 0;
    const worker = `fy_device_id_${'a'.repeat(22)}`;
    const host = await testHost({
      plugins: [daemon],
      fakes: { gate, vault: new FakeVault() },
      vault: { PROXY_USER: 'fixture-user', PROXY_PASSWORD: 'fixture-password' },
      config: {
        'browsers.yaml': {
          identities: {
            agent: {
              machine: worker,
              ...(selection === 'own'
                ? {
                    proxy: {
                      url: 'http://own.test:8080',
                      username: '${secret:PROXY_USER}',
                      password: '${secret:PROXY_PASSWORD}',
                      bypass: [],
                    },
                  }
                : {}),
            },
          },
        },
      },
      uses: {
        ferrets: { get: async () => ({ name: 'fixture' }) },
        proxies: {
          workerProxy: async () => ({
            proxy: fakeProxy('home', 'http://proxy.test:8080', 'fixture-password'),
            onDown: 'stop',
            valid: () => true,
          }),
        },
        remotes: {
          state: () => 'online',
          open: async (_machine: string, _kind: string, _launch: string, options: RemoteOpenOptions) => {
            await options.before?.(worker);
            sent++;
            return { ok: false, sentence: 'must not send' };
          },
        },
      },
    });
    try {
      // Act
      const result = await host.request('POST', '/v1/ferrets/f1/browser', { body: { action: 'start' }, as: owner() });
      // Assert
      expect(result.status).not.toBe(200);
      expect(result.body).toContain('audit append failed');
      expect(sent).toBe(0);
    } finally {
      await host.stop();
    }
  });

test('an enabled provider that recovers after boot still retires inherited worker browsers on withdrawal', async () => {
  // Arrange: beforeListen sees an unavailable provider; the first successful launch sees it recover.
  const { implementDaemon } = await import('@ferretry/kernel/manifest');
  const { buildBrowsers } = await import('../../../daemon/index.ts');
  const { fakeProxies, fakeProxy } = await import('@ferretry/plugin-proxies/contract/testing');
  let available: import('@ferretry/plugin-proxies/contract').ProxiesApi | undefined;
  let changed: (() => void) | undefined;
  const children: import('@ferretry/kernel/contract').ChildHandle[] = [];
  let closes = 0;
  const far = processWorkers(new URL('./fixtures/fake-worker.mjs', import.meta.url));
  const half = implementDaemon(daemon.manifest, {
    build: ctx =>
      buildBrowsers({ ...ctx, uses: { ...ctx.uses, proxies: { enabled: () => true, current: () => available } } }),
  });
  const host = await testHost({
    plugins: [half],
    fakes: { gate: new FakeGate(), vault: new FakeVault() },
    config: { 'browsers.yaml': { identities: { agent: { machine: 'worker' } } } },
    uses: {
      ferrets: { get: async () => ({ name: 'fixture' }) },
      remotes: {
        state: () => 'online',
        open: async (_machine: string, _kind: string, _launch: string, options?: RemoteOpenOptions) => {
          const child = far.start(['ready'], { PATH: process.env.PATH ?? '' });
          children.push(child);
          const remote: RemoteProcess = {
            output: child.stdout,
            write: text => child.write(text),
            close: () => {
              closes++;
              child.kill('SIGTERM');
            },
            ended: child.exited.then(code => ({ code, sentence: 'exited' })),
          };
          options?.started?.(remote);
          return { ok: true, process: remote };
        },
      },
    },
  });
  try {
    const refused = await host.request('POST', '/v1/ferrets/f1/browser', { body: { action: 'start' }, as: owner() });
    expect(refused.body).toContain('will not go direct');
    const proxy = fakeProxy('home', 'http://proxy.test:8080');
    available = {
      ...fakeProxies([proxy], { via: 'home' }),
      workerProxy: async () => ({ proxy, onDown: 'stop', valid: () => true }),
      onWorkerProxyChange: listener => {
        changed = listener;
        return () => {
          changed = undefined;
        };
      },
    };
    // Act: recover, launch, then withdraw on the recovered provider's real subscription.
    const opened = await host.request('POST', '/v1/ferrets/f1/browser', { body: { action: 'start' }, as: owner() });
    expect(opened.status).toBe(200);
    expect(changed).toBeDefined();
    changed?.();
    await children[0]?.exited;
    // Assert
    expect(closes).toBeGreaterThan(0);
  } finally {
    await host.stop();
    for (const child of children) {
      child.kill('SIGTERM');
      await child.exited;
    }
  }
}, 30_000);
