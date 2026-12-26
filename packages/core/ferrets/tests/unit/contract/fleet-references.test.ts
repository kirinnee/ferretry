import { describe, expect, it } from 'bun:test';
import { type FleetClient, FleetNames, fleetReferenceFields, parseFleet } from '../../../contract/fleet-references.ts';

const LIST = [
  { id: 'zoe', name: 'zoe', state: 'working', folder: '/work/zoe' },
  { id: 'kai', name: 'kai', state: 'idle', folder: '/work/kai' },
];

/** A client that counts the reads and answers the list, and a folder listing with one file. */
const clientOf = (answer: () => unknown = () => LIST) => {
  const calls: string[] = [];
  const client = {
    call: async (route: string) => {
      calls.push(route);
      if (route === 'GET /v1/ferrets') return answer();
      return { entries: [{ name: 'guard.ts', type: 'file' }] };
    },
  } as unknown as FleetClient;
  return { client, calls };
};

const fieldsFor = (store: FleetNames, ferret: string | undefined, client: FleetClient, opener = true) =>
  fleetReferenceFields({
    daemonId: 'ws',
    ferret,
    store,
    fleet: store.getSnapshot(),
    client,
    fileOpen: opener ? ({ open: () => true } as never) : undefined,
    showFiles: () => undefined,
  });

describe('the fleet a text is proved against', () => {
  it('reads nothing until a text holds a :name or an @path', async () => {
    const { client, calls } = clientOf();
    const store = new FleetNames(client);
    fieldsFor(store, 'zoe', client);
    await Promise.resolve();
    expect(calls).toEqual([]);
    expect(store.state()).toBe('unread');
  });

  it('asks for the list once, for any number of names, and proves a name only after the list is here', async () => {
    const { client, calls } = clientOf();
    const store = new FleetNames(client);
    const before = fieldsFor(store, 'zoe', client);
    expect(before.agentReferenceResolver({ name: 'kai' })).toBeNull();
    before.agentReferenceResolver({ name: 'zoe' });
    await store.ensure();
    expect(calls.filter(call => call === 'GET /v1/ferrets')).toHaveLength(1);
    const after = fieldsFor(store, 'zoe', client);
    expect(after.agentReferenceResolver({ name: 'kai' })).toEqual({ daemonId: 'ws', sessionId: 'kai', name: 'kai' });
  });

  it('proves a file only in the folder of its own ferret', async () => {
    const { client } = clientOf();
    const store = new FleetNames(client);
    await store.ensure();
    const fields = fieldsFor(store, 'zoe', client);
    const proved = await fields.resolveFilePaths?.(['guard.ts'], new AbortController().signal);
    expect(proved?.get('guard.ts')).toBe('guard.ts');
  });

  it('leaves a file as words with no ferret, no opener, a ferret the list lacks, or a list that failed', async () => {
    const { client } = clientOf();
    const store = new FleetNames(client);
    await store.ensure();
    expect(fieldsFor(store, undefined, client).resolveFilePaths).toBeUndefined();
    expect(fieldsFor(store, 'zoe', client, false).resolveFilePaths).toBeUndefined();
    const missing = await fieldsFor(store, 'nobody', client).resolveFilePaths?.(
      ['guard.ts'],
      new AbortController().signal,
    );
    expect(missing?.size).toBe(0);
    const bad = clientOf(() => {
      throw new Error('down');
    });
    const failed = new FleetNames(bad.client);
    const proved = await fieldsFor(failed, 'zoe', bad.client).resolveFilePaths?.(
      ['guard.ts'],
      new AbortController().signal,
    );
    expect(failed.state()).toBe('failed');
    expect(proved?.size).toBe(0);
  });

  it('tells a subscriber when the list arrives, and drops rows with no id', async () => {
    const { client } = clientOf(() => [...LIST, { name: 'no id' }]);
    const store = new FleetNames(client);
    let told = 0;
    store.subscribe(() => {
      told += 1;
    });
    await store.ensure();
    expect(told).toBe(1);
    expect([...store.getSnapshot().keys()]).toEqual(['zoe', 'kai']);
    expect(parseFleet({ ferrets: LIST }).get('kai')?.cwd).toBe('/work/kai');
  });
});
