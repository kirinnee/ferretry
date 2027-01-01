import { heldRead } from '@ferretry/kernel/manifest';
import { describe, expect, it } from 'bun:test';
import {
  FLEET_AGAIN_MS,
  type FleetClient,
  FleetNames,
  type FleetPorts,
  fleetReferenceFields,
  forgetFleetAgain,
  parseFleet,
} from '../../../contract/fleet-references.ts';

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

/** The two ports a plugin hands the store: its kernel's held read over the client, and a clock. */
const portsOf = (client: FleetClient, now: () => number = Date.now): FleetPorts => ({
  read: route => heldRead(client as unknown as Parameters<typeof heldRead>[0], route, { quiet: true }),
  now,
});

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
    const store = new FleetNames(portsOf(client));
    fieldsFor(store, 'zoe', client);
    await Promise.resolve();
    expect(calls).toEqual([]);
    expect(store.state()).toBe('unread');
  });

  it('asks for the list once, for any number of names, and proves a name only after the list is here', async () => {
    const { client, calls } = clientOf();
    const store = new FleetNames(portsOf(client));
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
    const store = new FleetNames(portsOf(client));
    await store.ensure();
    const fields = fieldsFor(store, 'zoe', client);
    const proved = await fields.resolveFilePaths?.(['guard.ts'], new AbortController().signal);
    expect(proved?.get('guard.ts')).toBe('guard.ts');
  });

  it('leaves a file as words with no ferret, no opener, a ferret the list lacks, or a list that failed', async () => {
    const { client } = clientOf();
    const store = new FleetNames(portsOf(client));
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
    const failed = new FleetNames(portsOf(bad.client));
    const proved = await fieldsFor(failed, 'zoe', bad.client).resolveFilePaths?.(
      ['guard.ts'],
      new AbortController().signal,
    );
    expect(failed.state()).toBe('failed');
    expect(proved?.size).toBe(0);
  });

  it('tells a subscriber when the list arrives, and drops rows with no id', async () => {
    const { client } = clientOf(() => [...LIST, { name: 'no id' }]);
    const store = new FleetNames(portsOf(client));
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

describe('the files a text shows', () => {
  const asking = () => {
    const asked: (Record<string, unknown> | undefined)[] = [];
    const client = {
      call: async (route: string, request?: Record<string, unknown>) => {
        if (route === 'GET /v1/ferrets') return LIST;
        asked.push({ route, ...request });
        return { base64: 'AAEC', size: 3 };
      },
    } as unknown as FleetClient;
    return { asked, client, store: new FleetNames(portsOf(client)) };
  };
  const read = async (client: FleetClient, store: FleetNames, path: string, folder: 'media' | 'workspace') =>
    await fieldsFor(store, 'zoe', client).media?.read({ folder, path }, new AbortController().signal);

  it('are read as files of the ferret whose text it is, from its media folder or its own', async () => {
    const { asked, client, store } = asking();
    expect(await read(client, store, 'bed.png', 'media')).toEqual({ bytes: new Uint8Array([0, 1, 2]) });
    expect(asked[0]).toMatchObject({
      params: { ferretId: 'zoe' },
      query: { path: 'bed.png', format: 'base64', scope: 'media' },
    });
    await read(client, store, 'pictures/bed.png', 'workspace');
    // Neither needs the list of ferrets; a path from the root of the disk does, and only inside this ferret's folder.
    expect(store.state()).toBe('unread');
    await read(client, store, '/work/zoe/pictures/bed.png', 'workspace');
    expect(asked.slice(1).map(each => (each?.query as { path?: string } | undefined)?.path)).toEqual([
      'pictures/bed.png',
      'pictures/bed.png',
    ]);
    expect(await read(client, store, '/work/kai/bed.png', 'workspace')).toHaveProperty('refused');
    expect(asked).toHaveLength(3);
  });

  it('are lent by one object, however often the page is built again, and by none without a ferret', () => {
    const { client, store } = asking();
    expect(fieldsFor(store, 'zoe', client).media).toBe(fieldsFor(store, 'zoe', client).media as never);
    expect(fieldsFor(store, 'kai', client).media).not.toBe(fieldsFor(store, 'zoe', client).media as never);
    expect(fieldsFor(store, undefined, client).media).toBeUndefined();
  });
});

describe('a ferret started after the list was read', () => {
  const NEW = { id: 'nia', name: 'nia', state: 'working', folder: '/work/nia' };

  it('becomes a link without a reload, asked for again once the minute is over', async () => {
    forgetFleetAgain();
    let answers: unknown[] = LIST;
    const { client, calls } = clientOf(() => answers);
    let now = 1_000_000;
    const store = new FleetNames(portsOf(client, () => now));
    await store.ensure();
    let told = 0;
    store.subscribe(() => {
      told += 1;
    });
    answers = [...LIST, NEW];
    // Inside the first minute nothing is asked.
    fieldsFor(store, 'zoe', client).agentReferenceResolver({ name: 'nia' });
    expect(calls.filter(call => call === 'GET /v1/ferrets')).toHaveLength(1);
    now += FLEET_AGAIN_MS;
    fieldsFor(store, 'zoe', client).agentReferenceResolver({ name: 'nia' });
    await Promise.resolve();
    await new Promise(done => setTimeout(done, 0));
    expect(calls.filter(call => call === 'GET /v1/ferrets')).toHaveLength(2);
    expect(told).toBe(1);
    expect(fieldsFor(store, 'zoe', client).agentReferenceResolver({ name: 'nia' })).toEqual({
      daemonId: 'ws',
      sessionId: 'nia',
      name: 'nia',
    });
  });

  it('asks once for ten unknown names inside a minute, and not at all when every name is known', async () => {
    forgetFleetAgain();
    const { client, calls } = clientOf();
    let now = 5_000_000;
    const store = new FleetNames(portsOf(client, () => now));
    await store.ensure();
    now += FLEET_AGAIN_MS;
    for (let name = 0; name < 10; name += 1)
      fieldsFor(store, 'zoe', client).agentReferenceResolver({ name: `ghost${name}` });
    await new Promise(done => setTimeout(done, 0));
    expect(calls.filter(call => call === 'GET /v1/ferrets')).toHaveLength(2);
    const quiet = clientOf();
    const calm = new FleetNames(portsOf(quiet.client, () => now + 10 * FLEET_AGAIN_MS));
    await calm.ensure();
    fieldsFor(calm, 'zoe', quiet.client).agentReferenceResolver({ name: 'kai' });
    await new Promise(done => setTimeout(done, 0));
    expect(quiet.calls.filter(call => call === 'GET /v1/ferrets')).toHaveLength(1);
  });

  it('keeps the names it has when the read again fails', async () => {
    forgetFleetAgain();
    let fail = false;
    const { client } = clientOf(() => {
      if (fail) throw new Error('down');
      return LIST;
    });
    let now = 9_000_000;
    const store = new FleetNames(portsOf(client, () => now));
    await store.ensure();
    fail = true;
    now += FLEET_AGAIN_MS;
    fieldsFor(store, 'zoe', client).agentReferenceResolver({ name: 'ghost' });
    await new Promise(done => setTimeout(done, 0));
    expect(store.state()).toBe('read');
    expect([...store.getSnapshot().keys()]).toEqual(['zoe', 'kai']);
  });
});
