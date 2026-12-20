import { describe, expect, test } from 'bun:test';
import { readUntil, splice } from '../../../daemon/lib/stream.ts';
import { FakeSocket, until } from '../support/fake-socket.ts';

const twoBytes = (buffer: Buffer): number | undefined => (buffer.length >= 2 ? 2 : undefined);

describe('readUntil', () => {
  test('answers when enough has arrived, across chunks, and hands back what came past it', async () => {
    const socket = new FakeSocket();
    const read = readUntil(socket.asSocket(), twoBytes, 1_000);
    socket.emit('data', Buffer.from([1]));
    socket.emit('data', Buffer.from([2, 3, 4]));
    const { head, rest } = await read;
    expect([...head]).toEqual([1, 2]);
    expect([...rest]).toEqual([3, 4]);
  });

  test('stops listening and pauses the socket once it has answered, so the rest stays for the next reader', async () => {
    const socket = new FakeSocket();
    const read = readUntil(socket.asSocket(), twoBytes, 1_000);
    socket.emit('data', Buffer.from([1, 2]));
    await read;
    expect(socket.isPaused()).toBe(true);
    expect(socket.listenerCount('data')).toBe(0);
    expect(socket.listenerCount('close')).toBe(0);
    expect(socket.timeoutMs).toBe(0);
  });

  test('asks for the idle timeout it was given and starts the socket flowing', async () => {
    const socket = new FakeSocket();
    socket.pause();
    const read = readUntil(socket.asSocket(), twoBytes, 321);
    expect(socket.timeoutMs).toBe(321);
    expect(socket.isPaused()).toBe(false);
    socket.emit('data', Buffer.from([9, 9]));
    await read;
  });

  test('rejects when the stream ends before enough arrived', async () => {
    const socket = new FakeSocket();
    const read = readUntil(socket.asSocket(), twoBytes, 1_000);
    socket.emit('data', Buffer.from([1]));
    socket.emit('close');
    await expect(read).rejects.toThrow('the connection ended');
  });

  test('rejects when the socket errors', async () => {
    const socket = new FakeSocket();
    const read = readUntil(socket.asSocket(), twoBytes, 1_000);
    socket.emit('error', new Error('reset'));
    await expect(read).rejects.toThrow('the connection ended');
  });

  test('rejects when the socket stays quiet past the timeout', async () => {
    const socket = new FakeSocket();
    const read = readUntil(socket.asSocket(), twoBytes, 50);
    socket.onTimeout?.();
    await expect(read).rejects.toThrow('the connection ended');
  });
});

describe('splice', () => {
  test('carries bytes both ways as they arrive and turns Nagle off on both ends', async () => {
    const a = new FakeSocket();
    const b = new FakeSocket();
    splice(a.asSocket(), b.asSocket());
    expect([a.noDelay, b.noDelay]).toEqual([true, true]);
    a.push(Buffer.from('to b'));
    b.push(Buffer.from('to a'));
    await until(() => b.text() === 'to b' && a.text() === 'to a', 'both directions carried');
  });

  test('writes what was already read past the head first, to the side that is waiting for it', () => {
    const a = new FakeSocket();
    const b = new FakeSocket();
    splice(a.asSocket(), b.asSocket(), { toA: Buffer.from('for a'), toB: Buffer.from('for b') });
    expect(a.text()).toBe('for a');
    expect(b.text()).toBe('for b');
  });

  test('writes nothing for an empty or absent pending piece', () => {
    const a = new FakeSocket();
    const b = new FakeSocket();
    splice(a.asSocket(), b.asSocket(), { toA: Buffer.alloc(0) });
    expect(a.written).toEqual([]);
    expect(b.written).toEqual([]);
  });

  test('one end closing ends both', () => {
    const a = new FakeSocket();
    const b = new FakeSocket();
    splice(a.asSocket(), b.asSocket());
    a.emit('close');
    expect([a.destroyed, b.destroyed]).toEqual([true, true]);
  });

  test('one end erroring ends both, and the error does not escape', () => {
    const a = new FakeSocket();
    const b = new FakeSocket();
    splice(a.asSocket(), b.asSocket());
    b.emit('error', new Error('reset'));
    expect([a.destroyed, b.destroyed]).toEqual([true, true]);
  });
});
