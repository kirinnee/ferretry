import { describe, expect, test } from 'bun:test';
import type { ApiRequest, SyncSource } from '@ferretry/kernel/contract';
import { contributions } from '../../../support/tail-source.ts';
import { fakeTail, record } from './support.ts';

const local = { kind: 'local', privileged: false } as ApiRequest['arrival'];
const DEVICE = { arrival: { kind: 'carried' }, principal: { kind: 'device' } } as unknown as ApiRequest;
const HOST_TOKEN = { arrival: local } as ApiRequest;

function contributed(tailView: unknown): SyncSource {
  const [only, ...rest] = contributions(tailView);
  expect(rest).toEqual([]);
  expect(only?.id).toBe('conversation');
  return only?.item as SyncSource;
}

describe('the tail feature', () => {
  test('contributes one `conversation` source over Ferrets’ synchronous tail view, asked for the ferret named', () => {
    const asked: string[] = [];
    const held = fakeTail([record(1)]);
    const source = contributed((ferret: string) => {
      asked.push(ferret);
      return ferret === 'f1' ? { all: held.tail.all, subscribe: held.tail.subscribe } : undefined;
    });

    expect(source.kind).toBe('conversation');
    expect(source.head('conversation:f1')).toEqual({ epoch: 1, seq: 1 });
    expect(source.head('conversation:f2')).toBeUndefined();
    expect(asked).toEqual(['f1', 'f2']);
  });

  test('a caller is asked again for every object: a paired device sees a ferret that has a tail, a local token sees nothing', () => {
    const held = fakeTail([record(1)]);
    const source = contributed((ferret: string) => (ferret === 'f1' ? held.tail : undefined));

    expect(source.allows('conversation:f1', DEVICE)).toBe(true);
    expect(source.allows('conversation:f1', HOST_TOKEN)).toBe(false);
    expect(source.allows('conversation:f2', DEVICE)).toBe(false);
  });

  test('a ferret token, the warden token and the host admin token are refused (no session principal); a limited device is let in, its grants being the socket’s', () => {
    const held = fakeTail([record(1)]);
    const source = contributed((ferret: string) => (ferret === 'f1' ? held.tail : undefined));
    const bearing = (token: string): ApiRequest =>
      ({ arrival: local, headers: new Map([['authorization', `Bearer ${token}`]]) }) as unknown as ApiRequest;

    for (const token of ['ferret-token', 'warden-token', 'admin-token'])
      expect(source.allows('conversation:f1', bearing(token))).toBe(false);
    // A `--limited` device holds `fleet.use` only: it is still a device, and Gate asked the socket for that grant.
    expect(source.allows('conversation:f1', DEVICE)).toBe(true);
  });

  test('before Ferrets has wired its mirror every object is gone, and nothing throws', () => {
    const source = contributed(undefined);

    expect(source.allows('conversation:f1', DEVICE)).toBe(false);
    expect(source.head('conversation:f1')).toBeUndefined();
    expect(source.snapshot('conversation:f1', 1000)).toBeUndefined();
    expect(source.ready).toBeUndefined();
  });

  test('is ready for a conversation when Ferrets says so of that ferret', async () => {
    const asked: string[] = [];
    const ready = async (ferret: string): Promise<void> => {
      asked.push(ferret);
    };
    const [only] = contributions(() => undefined, {
      down: () => false,
      onDown: () => () => undefined,
      ready,
      late: () => false,
    });
    await only?.item.ready?.('conversation:f1');

    expect(asked).toEqual(['f1']);
  });
});
