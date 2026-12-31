import { describe, expect, test } from 'bun:test';
import { BUS_PATH, SessionTransport } from '../../../src/session/session-transport.ts';
import { newDaemonIdentity, relayCrypto, testDevice } from '../../../src/testing/relay.ts';
import { rotatingDial } from '../../../src/testing/rotating-daemon.ts';

/**
 * The app's plugin events come from the kernel's bus socket (`GET /v1/bus`), never from Ferrets' journal stream
 * (`/v1/events`), which carries no plugin event (no guarantees row).
 */
describe('the session transport event feed', () => {
  test('(no guarantees row) events() opens the kernel bus socket, not the ferret journal stream', async () => {
    const identity = await newDaemonIdentity();
    const device = await testDevice('fy_dev_events');
    const route = rotatingDial(identity, {
      accepts: () => [device.publicKey],
      rotateBy: () => undefined,
      respond: async () => ({ status: 200, body: {} }),
    });
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: identity.daemonId,
      device: device.claim,
      dial: route.dial,
    });
    const opened: string[] = [];
    transport.socket = path => {
      opened.push(path);
      return { close: () => undefined } as ReturnType<SessionTransport['socket']>;
    };

    const stop = transport.events(
      () => undefined,
      () => undefined,
    );
    stop();

    expect(BUS_PATH).toBe('/v1/bus');
    expect(opened).toEqual(['/v1/bus']);
  });

  test("the daemon's answer to a refused feed reaches the client (a locked machine's 401), with the close code", async () => {
    const identity = await newDaemonIdentity();
    const device = await testDevice('fy_dev_refused');
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: identity.daemonId,
      device: device.claim,
      dial: rotatingDial(identity, {
        accepts: () => [device.publicKey],
        rotateBy: () => undefined,
        respond: async () => ({ status: 200, body: {} }),
      }).dial,
    });
    const refusal = { status: 401, body: { code: 'unlock_required' } };
    transport.socket = (_path, listeners) => {
      listeners.onClose('refused', 1008, refusal);
      return { close: () => undefined } as ReturnType<SessionTransport['socket']>;
    };
    const heard: unknown[] = [];
    transport.events(
      () => undefined,
      (...closed) => heard.push(closed),
    );
    expect(heard).toEqual([['refused', 1008, refusal]]);
  });

  test('a page that hears of a change, or whose line came back, reads anew: never by a read that left before', async () => {
    const identity = await newDaemonIdentity();
    const device = await testDevice('fy_dev_anew');
    let letGo = (): void => undefined;
    let asked = 0;
    const route = rotatingDial(identity, {
      accepts: () => [device.publicKey],
      rotateBy: () => undefined,
      respond: async () => {
        asked += 1;
        await new Promise<void>(resolve => {
          letGo = resolve;
        });
        return { status: 200, body: {} };
      },
    });
    /** What left the page: the daemon of this rig takes one request after the other. */
    let sent = 0;
    const transport = new SessionTransport({
      crypto: relayCrypto,
      daemonId: identity.daemonId,
      device: device.claim,
      dial: events => {
        const socket = route.dial(events);
        return {
          ...socket,
          send: bytes => {
            sent += 1;
            socket.send(bytes);
          },
        };
      },
    });
    let line: Parameters<SessionTransport['socket']>[1] | undefined;
    transport.socket = (_path, listeners) => {
      line = listeners;
      return { close: () => undefined } as ReturnType<SessionTransport['socket']>;
    };
    let reads: Promise<unknown>[] = [];
    const read = (): void => void reads.push(transport.request({ method: 'GET', path: '/v1/usage' }));
    const turns = async (): Promise<void> => {
      for (let turn = 0; turn < 30; turn += 1) await new Promise(resolve => setTimeout(resolve, 1));
    };
    transport.events(read, () => undefined, read);

    for (const tells of [() => line?.onFrame('{"name":"asks.v2.changed","payload":{}}'), () => line?.onOpen?.()]) {
      const before = asked;
      read();
      while (asked === before) await turns();
      const left = sent;
      read();
      await turns();
      expect(sent - left).toBe(0);
      tells();
      await turns();
      expect(sent - left).toBe(1);
      letGo();
      while (asked < before + 2) await turns();
      letGo();
      await Promise.all(reads);
      reads = [];
    }
  });
});
