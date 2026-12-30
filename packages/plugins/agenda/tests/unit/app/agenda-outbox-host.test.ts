import { describe, expect, test } from 'bun:test';
import { hostAgendaOutbox } from '../../../app/features/outbox/agenda-outbox-host.ts';
import { watchOnline } from '../../../app/features/outbox/agenda-outbox-triggers.ts';
import type { AgendaFleet } from '../../../app/lib/agenda-fleet.ts';

const fakeFleet = () => {
  const log: string[] = [];
  const fleet = {
    offerBackground: (daemon: string) => {
      log.push(`offer ${daemon}`);
      return () => log.push(`withdraw ${daemon}`);
    },
    answers: {
      replies: {
        connected: (daemon: string, live: boolean) => {
          log.push(`${daemon} ${live ? 'connected' : 'away'}`);
        },
      },
      outbox: {
        drainDaemon: async (daemon: string) => {
          log.push(`drain ${daemon}`);
        },
      },
    },
  } as unknown as AgendaFleet;
  return { fleet, log };
};

describe('the outbox host', () => {
  test('offers its machine’s client, and sends what waits each time the machine’s event feed comes live', () => {
    const { fleet, log } = fakeFleet();
    const listeners = new Set<(live: boolean) => void>();
    const client = {
      feed: {
        subscribeLive: (listener: (live: boolean) => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    };
    const stop = hostAgendaOutbox(fleet, { daemon: 'daemon-a', client: client as never });
    expect(log).toEqual(['offer daemon-a']);
    for (const listener of listeners) listener(false);
    expect(log).toEqual(['offer daemon-a', 'daemon-a away']);
    for (const listener of listeners) listener(true);
    expect(log).toEqual(['offer daemon-a', 'daemon-a away', 'daemon-a connected', 'drain daemon-a']);
    stop();
    expect(log.slice(-2)).toEqual(['daemon-a connected', 'withdraw daemon-a']);
    expect(listeners.size).toBe(0);
  });

  test('works over a client with no feed', () => {
    const { fleet, log } = fakeFleet();
    hostAgendaOutbox(fleet, { daemon: 'daemon-a', client: {} as never })();
    expect(log).toEqual(['offer daemon-a', 'daemon-a connected', 'withdraw daemon-a']);
  });
});

describe('watchOnline', () => {
  test('sends everything the moment the browser says it is online, and stops listening when told to', () => {
    const handlers = new Set<() => void>();
    const source = {
      addEventListener: (_type: 'online', listener: () => void) => void handlers.add(listener),
      removeEventListener: (_type: 'online', listener: () => void) => void handlers.delete(listener),
    };
    let drained = 0;
    const stop = watchOnline(
      {
        drainAll: async () => {
          drained += 1;
        },
      },
      source,
    );
    for (const handler of handlers) handler();
    expect(drained).toBe(1);
    stop();
    expect(handlers.size).toBe(0);
  });
});
