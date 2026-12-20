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
