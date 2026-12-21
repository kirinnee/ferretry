import { afterEach, expect, test } from 'bun:test';
import type { DeviceSync, ObjectView } from '@ferretry/app';
import { ensureDom, mount, runAsync, type Mounted } from '@ferretry/app/testing';
import { useConversationLog } from '../../../../app/chat/use-conversation-log.ts';
import { fakeClient } from '../../../support/app/fake-client.ts';

ensureDom();
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

test('follows exactly one shell object, draws its rows live and never asks log-page', async () => {
  const listeners = new Set<() => void>();
  const follows: string[] = [];
  let releases = 0;
  let acquired = 0;
  let object: ObjectView = {
    id: 'conversation:f',
    generation: 0,
    status: 'loading',
    value: undefined,
    version: undefined,
    asOf: undefined,
    more: false,
    gaps: [],
  };
  const sync = {
    register: () => {},
    acquire: () => {
      acquired++;
      return () => {
        releases++;
      };
    },
    store: {
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      get: () => object,
      follow: (id: string) => {
        follows.push(id);
        return () => {
          releases++;
        };
      },
    },
  } as unknown as DeviceSync;
  const client = fakeClient({}, 'alpha');
  function Probe() {
    const log = useConversationLog(sync, client, 'f');
    return <p>{log.entries.map(row => row.text).join('|')}</p>;
  }
  mounted = await mount(<Probe />);
  expect(follows).toEqual(['conversation:f']);
  expect(acquired).toBe(1);
  await runAsync(async () => {
    object = {
      ...object,
      status: 'live',
      value: [{ id: 'a1', version: { epoch: 1, seq: 1 }, kind: 'assistant-text', text: 'Invented first answer' }],
      version: { epoch: 1, seq: 1 },
    };
    for (const listener of listeners) listener();
  });
  expect(mounted.container.textContent).toBe('Invented first answer');
  expect(client.calls).toEqual([]);
  await mounted.unmount();
  mounted = undefined;
  expect(releases).toBe(2);
  expect(listeners.size).toBe(0);
});
