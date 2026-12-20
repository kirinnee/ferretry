import { expect, test } from 'bun:test';
import { defineEvent } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { DaemonWall, type FetchedPluginPort, type FrameHandlers } from '../../../src/loading/wall.ts';
import { createPortClient } from '../../../src/plugin-kit/index.ts';

const handlers: FrameHandlers = {
  onDescribed: () => undefined,
  onFailed: () => undefined,
  onRendered: () => undefined,
  onBeat: () => undefined,
  onError: () => undefined,
  onResize: () => undefined,
};

test('the same half on two daemon ports keeps calls, events, headers and teardown scoped to each host', async () => {
  // Arrange
  function host(daemon: string) {
    const calls: unknown[] = [];
    let emit: ((name: string, value: unknown) => void) | undefined;
    const port: FetchedPluginPort = {
      request: async (plugin, request) => {
        calls.push({ plugin, ...request });
        return { status: 202, body: { daemon } };
      },
      listen: (_plugin, listener) => {
        emit = listener;
        return () => {
          emit = undefined;
        };
      },
    };
    const subject = createPortClient(message => gate.receive(message));
    const gate = new DaemonWall(daemon, port).open('notes', message => subject.receive(message), handlers);
    return { ...subject, gate, calls, emit: (name: string, value: unknown) => emit?.(name, value) };
  }
  const first = host('first'),
    second = host('second');
  const changed = defineEvent('notes.changed', z.string());
  const heardFirst: string[] = [],
    heardSecond: string[] = [];
  first.client.subscribe(changed, value => heardFirst.push(value));
  second.client.subscribe(changed, value => heardSecond.push(value));
  // Act
  expect(
    await first.client.callWithStatus?.('GET /v1/notes/list', { quiet: true, headers: { 'x-fy-agenda-channel': '2' } }),
  ).toEqual({ status: 202, body: { daemon: 'first' } });
  expect(await second.client.call('GET /v1/notes/list')).toEqual({ daemon: 'second' });
  await expect(first.client.call('GET /v1/other/list')).rejects.toMatchObject({ code: 'plugin_request_refused' });
  first.emit('notes.changed', 'first event');
  second.emit('notes.changed', 'second event');
  first.close();
  first.gate.close();
  first.emit('notes.changed', 'gone');
  second.emit('notes.changed', 'still here');
  // Assert
  expect(first.calls).toHaveLength(1);
  expect(second.calls).toHaveLength(1);
  expect(first.calls[0]).toMatchObject({ plugin: 'notes', headers: { 'x-fy-agenda-channel': '2' }, quiet: true });
  expect(heardFirst).toEqual(['first event']);
  expect(heardSecond).toEqual(['second event', 'still here']);
  second.close();
  second.gate.close();
});
