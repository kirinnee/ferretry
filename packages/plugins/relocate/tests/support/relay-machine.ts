import { onTestFinished } from 'bun:test';
import { connector, fakeDeviceClaims, WebCryptoRelayCrypto } from '@ferretry/app/testing';
import { bytesResponse, jsonResponse, type ApiRequest } from '@ferretry/kernel/contract';
import { session } from '@ferretry/kernel/host';
import type { DaemonIdentity } from '@ferretry/std/sealing';
import { createIdentitySigner } from '../../../../core/kernel/host/session/signer.ts';
import { CarrierRouter } from '../../../connections/app/carriers/router.ts';
import { HandTimers } from '../../../connections/tests/support/browser-network.ts';
import { kernelFixture } from '../../../connections/tests/support/kernel-session.ts';
import { RendezvousBridge, RELAY_ORIGIN } from '../../../connections/tests/support/rendezvous-bridge.ts';
import type { BrowserSocket } from '../../../connections/app/adapters/browser-relay-dial.ts';
import type { Machine } from '../../app/lib/move.ts';
import { crypto } from './identity.ts';

/** Real browser session, rendezvous Worker and daemon RelayLink; only sockets and neighbour ports are scripted. */
export async function relayMachine(
  identity: DaemonIdentity,
  name: string,
  serve: (request: ApiRequest, body: unknown, holder: string) => Promise<unknown>,
) {
  const original = await kernelFixture();
  const device = await original.paired();
  const signing = {
    daemonId: identity.daemonId,
    publicKeySpki: identity.publicKeySpki,
    sign: async (bytes: Uint8Array) => await crypto.signEd25519(identity.privateKey, bytes),
  };
  const requests: ApiRequest[] = [];
  let before: ((request: ApiRequest) => Promise<void>) | undefined;
  let after: ((request: ApiRequest) => Promise<void>) | undefined;
  const layer = session.createSessionLayer({
    crypto: new session.WebCryptoSessionCrypto(),
    identity: signing,
    modes: key =>
      key !== 'device'
        ? undefined
        : {
            principalKind: 'device',
            holder: async proof =>
              (proof.body as { deviceId?: string }).deviceId === device.deviceId
                ? { holder: device.deviceId as never, key: device.publicKey }
                : undefined,
            watch: () => () => undefined,
          },
    dispatch: async request => {
      requests.push(request);
      await before?.(request);
      try {
        const text = await request.text();
        const result = await serve(
          request,
          text === '' ? undefined : JSON.parse(text),
          `${request.principal?.kind}:${String(request.principal?.holder)}`,
        );
        await after?.(request);
        return result instanceof Uint8Array ? bytesResponse(result, 'application/octet-stream') : jsonResponse(result);
      } catch (error) {
        const refused = error as Error & { status?: number; code?: string };
        return jsonResponse({ message: refused.message, code: refused.code }, refused.status ?? 500);
      }
    },
    sockets: { upgrade: async () => ({ outcome: 'unclaimed' }), reauthorize: () => true },
    clock: original.clock as never,
  });
  const bridge = new RendezvousBridge();
  await bridge.admitDaemon({
    ...original,
    daemonId: identity.daemonId,
    signer: { daemonId: identity.daemonId, sign: createIdentitySigner(signing).sign },
    layer,
  });
  const sockets: BrowserSocket[] = [];
  const timers = new HandTimers();
  const router = new CarrierRouter({
    openSocket: url => {
      const socket = bridge.openSocket(url);
      sockets.push(socket);
      return socket;
    },
    after: timers.after,
    now: () => 0,
    preference: () => 'relay',
    hostedRelay: async () => undefined,
  });
  const shellCrypto = new WebCryptoRelayCrypto();
  const transport = await connector({
    crypto: shellCrypto,
    claims: fakeDeviceClaims({
      claims: {
        [identity.daemonId]: {
          deviceId: device.deviceId,
          key: shellCrypto.deviceKeyHandle(device.privateKey),
          appSession: device.appSession,
        },
      },
    }),
    carriers: [router.dialer()],
    direct: () => {
      throw new Error('this device cannot dial a daemon directly');
    },
  })({
    daemon: identity.daemonId,
    machine: name,
    deviceId: device.deviceId,
    address: 'https://unreachable.example.test',
    carriers: [{ kind: 'relay', url: RELAY_ORIGIN }],
    pairedAt: 1,
    lastSelectedAt: 1,
  });
  if (transport === undefined) throw new Error('no relay transport');
  onTestFinished(() => {
    transport.close?.();
    bridge.dispose();
  });
  const machine: Machine = {
    daemon: identity.daemonId,
    name,
    press: async act => await act(),
    client: {
      call: (async (route: string, init: { params?: Record<string, string>; body?: unknown } = {}) => {
        const [method = '', template = ''] = route.split(' ');
        const path = template.replace(/:([A-Za-z]+)/gu, (_, param: string) =>
          encodeURIComponent(init.params?.[param] ?? ''),
        );
        let answer: Awaited<ReturnType<typeof transport.request>>;
        try {
          answer = await transport.request({ method, path, ...(init.body === undefined ? {} : { body: init.body }) });
        } catch (error) {
          throw Object.assign(error as Error, { carrier: true });
        }
        if (answer.status >= 400) throw new Error((answer.body as { message: string }).message);
        return answer.body;
      }) as Machine['client']['call'],
    },
  };
  return {
    machine,
    bridge,
    requests,
    before: (fn: typeof before) => {
      before = fn;
    },
    after: (fn: typeof after) => {
      after = fn;
    },
    drop: async (lane: 'request' | 'bulk') => {
      // A real socket loss: the browser loses its pending request and the rendezvous tears down that session.
      const index = lane === 'request' ? 0 : sockets.length - 1;
      const current = sockets[index];
      if (current === undefined) throw new Error('no open carrier');
      current.onmessage = null;
      current.onclose?.({ code: 1006, reason: 'test carrier lost' });
      const client = bridge.objectState.sockets[index + 1];
      if (client === undefined) throw new Error('no rendezvous client');
      await bridge.rendezvous.webSocketClose(client);
    },
  };
}
