import { describe, expect, it } from 'bun:test';
import { PLACES_PER_ROUTE, RoutePlaces } from '../../../src/client/route-places.ts';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { CORE, FakeTransport, inventoryOf, json, surface } from './fixtures.ts';

const LISTS = 'GET /v1/trees/:id';
const BOARD = surface('trees', { routes: [LISTS, 'GET /v1/chat', 'POST /v1/chat', 'POST /v1/trees/:id'] });
const SURFACES = [...CORE, BOARD];
const turnOfThePage = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

/** A machine that answers its own list of plugins at once and holds every other answer until the test lets it go. */
const holding = async () => {
  const held: { readonly path: string; readonly go: () => void }[] = [];
  const transport = new FakeTransport((request: TransportRequest): Promise<TransportAnswer> | TransportAnswer => {
    if (request.path === '/v1/plugins') return json(inventoryOf(SURFACES));
    if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
    return new Promise(resolve => {
      held.push({ path: `${request.method} ${request.path}`, go: () => resolve(json({ ok: true })) });
    });
  });
  const client = new DaemonClient({ transport, surfaces: SURFACES });
  await client.start();
  return { client, held, sent: () => held.map(one => one.path) };
};

describe('no single kind of read fills the line', () => {
  it('holds a herd of one route to its places, in the order asked, while another read and every press go at once', async () => {
    const { client, held, sent } = await holding();
    const trees = client.forPackage('trees');
    const herd = Array.from({ length: 100 }, (_, n) => trees.call(LISTS, { params: { id: `r${String(n)}` } }));
    await turnOfThePage();
    expect(sent()).toEqual(Array.from({ length: PLACES_PER_ROUTE }, (_, n) => `GET /v1/trees/r${String(n)}`));
    void trees.call('GET /v1/chat');
    void trees.call('POST /v1/chat', { body: {} });
    void trees.call('POST /v1/trees/:id', { params: { id: 'mine' }, body: {} });
    void trees.call(LISTS, { params: { id: 'pressed' }, quiet: false });
    await turnOfThePage();
    expect(sent().slice(PLACES_PER_ROUTE).toSorted()).toEqual([
      'GET /v1/chat',
      'GET /v1/trees/pressed',
      'POST /v1/chat',
      'POST /v1/trees/mine',
    ]);
    held[0]?.go();
    await turnOfThePage();
    expect(sent().at(-1)).toBe(`GET /v1/trees/r${String(PLACES_PER_ROUTE)}`);
    for (let done = 0; done < held.length; done += 1) {
      held[done]?.go();
      await turnOfThePage();
    }
    expect(await Promise.all(herd)).toHaveLength(100);
  });

  it('a read whose caller stopped waiting leaves the line and is never sent', async () => {
    const places = new RoutePlaces(1);
    const sent: string[] = [];
    let finish: () => void = () => undefined;
    const first = places.run(
      'a',
      () =>
        new Promise<string>(resolve => {
          sent.push('first');
          finish = () => resolve('done');
        }),
    );
    const left = new AbortController();
    const second = places.run('a', async () => void sent.push('second'), left.signal);
    const third = places.run('a', async () => void sent.push('third'), new AbortController().signal);
    left.abort(new Error('left'));
    expect(await second.catch((cause: Error) => cause.message)).toBe('left');
    expect(await places.run('a', async () => 0, left.signal).catch((cause: Error) => cause.message)).toBe('left');
    finish();
    expect(await first).toBe('done');
    await third;
    expect(sent).toEqual(['first', 'third']);
  });

  it('a read that fails gives its place back', async () => {
    const places = new RoutePlaces(1);
    const failed = places.run('a', () => Promise.reject(new Error('no')));
    const next = places.run('a', async () => 7);
    expect(await failed.catch((cause: Error) => cause.message)).toBe('no');
    expect(await next).toBe(7);
    expect(await places.run('a', async () => 8)).toBe(8);
  });
});
