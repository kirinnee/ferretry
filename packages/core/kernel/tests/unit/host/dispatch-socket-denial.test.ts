/**
 * What the dispatcher's socket wrapper does with a frame's own denial: only a caller that lost standing ends the whole
 * stream; a denial that belongs to one thing the stream shows drops that frame and leaves the stream open.
 */
import { expect, test } from 'bun:test';
import type { PluginId } from '../../../contract/ids.ts';
import type { SocketDownstream, SocketHandler } from '../../../contract/socket.ts';
import { Dispatcher, type MountedSocket } from '../../../host/dispatch.ts';
import { recordingAdmission, request } from './fixtures.ts';

async function open(options: { drained: boolean }) {
  const standing = { admitted: true };
  const admission = { ...recordingAdmission(), readmit: () => standing.admitted };
  const captured: { down?: SocketDownstream; closedHandler: number } = { closedHandler: 0 };
  const socket = {
    method: 'GET',
    path: '/v1/thing',
    minimum: 'authenticated',
    caller: 'any',
    audit: { skip: 'test' },
    guard: { none: 'test' },
    owner: { plugin: 'board' as PluginId, title: 'Board', serving: () => ({ kind: 'serving' as const }) },
    accept:
      async () =>
      async (down: SocketDownstream): Promise<SocketHandler> => {
        captured.down = down;
        return {
          open: async () => {},
          fromClient: () => {},
          close: () => {
            captured.closedHandler += 1;
          },
        };
      },
  } as unknown as MountedSocket;
  const dispatcher = new Dispatcher(
    { admission: () => admission, outputGuard: () => undefined, version: '5.0.0' },
    { routes: [], sockets: [socket], memberRoutes: [] },
  );
  const decision = await dispatcher.upgrade(request('GET', '/v1/thing'));
  if (decision.outcome !== 'accepted') throw new Error(decision.outcome);
  const sent: { frame: string; permit?: () => boolean; onDenied?: () => void }[] = [];
  const closes: number[] = [];
  let drainListener: (() => void) | undefined;
  const port: SocketDownstream = {
    send: (frame, permit, onDenied) => {
      sent.push({
        frame: String(frame),
        ...(permit === undefined ? {} : { permit }),
        ...(onDenied === undefined ? {} : { onDenied }),
      });
      return 1;
    },
    close: code => void closes.push(code),
    bufferedBytes: () => 0,
    ...(options.drained
      ? {
          drained: (listener: () => void) => {
            drainListener = listener;
            return () => {};
          },
        }
      : {}),
  };
  await decision.attach(port);
  return { standing, captured, sent, closes, drain: () => drainListener?.() };
}

test('a frame denied on its own drops that frame and leaves the stream open', async () => {
  const rig = await open({ drained: false });
  let denied = 0;
  rig.captured.down?.send(
    'x',
    () => false,
    () => {
      denied += 1;
    },
  );
  const sent = rig.sent[0];
  expect(sent?.permit?.()).toBe(false);
  sent?.onDenied?.();
  expect(denied).toBe(1);
  expect(rig.closes).toEqual([]);
});

test('a caller that lost standing ends the whole stream, whatever the frame says', async () => {
  const rig = await open({ drained: false });
  let denied = 0;
  rig.captured.down?.send(
    'x',
    () => true,
    () => {
      denied += 1;
    },
  );
  rig.standing.admitted = false;
  const sent = rig.sent[0];
  expect(sent?.permit?.()).toBe(false);
  sent?.onDenied?.();
  expect(denied).toBe(0);
  expect(rig.closes).toEqual([4401]);
  expect(rig.captured.closedHandler).toBe(1);
});

test('a frame sent without a denial handler has none passed down, and a lost standing refuses the send', async () => {
  const rig = await open({ drained: false });
  rig.captured.down?.send('x');
  expect(rig.sent[0]?.onDenied).toBeUndefined();
  rig.standing.admitted = false;
  expect(rig.captured.down?.send('y')).toBeUndefined();
  expect(rig.closes).toEqual([4401]);
});

test('a downstream that can say when it drains is passed through; one that cannot is not given one', async () => {
  const withDrain = await open({ drained: true });
  let woken = 0;
  withDrain.captured.down?.drained?.(() => {
    woken += 1;
  });
  withDrain.drain();
  expect(woken).toBe(1);
  const without = await open({ drained: false });
  expect(without.captured.down?.drained).toBeUndefined();
});
