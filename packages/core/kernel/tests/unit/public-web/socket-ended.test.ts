import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { Socket } from 'node:net';
import { socketEnded } from '../../../host/public-web/adapters/closed.ts';

/** A socket whose `closed` turns true when it is destroyed, a turn before its 'close' event, as a real one does. */
const fake = (): Socket & { destroyNow: () => void; announce: () => void } => {
  const emitter = new EventEmitter() as EventEmitter & {
    closed: boolean;
    destroyNow: () => void;
    announce: () => void;
  };
  emitter.closed = false;
  emitter.destroyNow = () => {
    emitter.closed = true;
  };
  emitter.announce = () => {
    emitter.emit('close');
  };
  return emitter as unknown as Socket & { destroyNow: () => void; announce: () => void };
};

const settled = async (promise: Promise<void>): Promise<boolean> => {
  let done = false;
  void promise.then(() => {
    done = true;
  });
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
  return done;
};

test('a socket registered at dial time ends only when its close event is announced, even if it already reads closed', async () => {
  const socket = fake();
  const registered = socketEnded(socket);
  socket.destroyNow();
  expect(socket.closed).toBe(true);
  const asked = socketEnded(socket);
  expect(await settled(asked)).toBe(false);
  socket.announce();
  expect(await settled(asked)).toBe(true);
  expect(await settled(registered)).toBe(true);
});

test('nothing to wait for: no socket, or one never registered that already reads closed', async () => {
  expect(await settled(socketEnded(undefined))).toBe(true);
  expect(await settled(socketEnded(null))).toBe(true);
  const late = fake();
  late.destroyNow();
  expect(await settled(socketEnded(late))).toBe(true);
});
