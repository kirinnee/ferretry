/**
 * The signing socket on a REAL unix socket in a temp folder: the peer is a real HTTP client over that socket. Only the
 * clock is held (so the ten-second bound on a peer that stalls can be fired without waiting ten seconds).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listenGpg, type GpgListener } from '../../../daemon/adapters/gpg-socket.ts';

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

/** A clock whose `after` is fired by the test, and which says how many are waiting. */
function heldClock() {
  const pending = new Set<() => void>();
  return {
    pending,
    clock: {
      after: (_duration: unknown, run: () => void) => {
        pending.add(run);
        return () => void pending.delete(run);
      },
    },
    fire: () => {
      for (const run of [...pending]) run();
    },
  };
}

async function open(sign: (payload: Uint8Array) => Promise<string>, clock = heldClock(), limit?: number) {
  const folder = mkdtempSync(join(tmpdir(), 'ga-gpg-'));
  const socket = join(folder, 'sign.sock');
  const listener: GpgListener = await listenGpg(socket, sign, clock.clock as never, limit);
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await listener.stop();
  };
  cleanup.push(async () => {
    await stop();
    rmSync(folder, { recursive: true, force: true });
  });
  const send = (path: string, init: RequestInit = {}) =>
    fetch(`http://localhost${path}`, { method: 'POST', ...init, unix: socket } as RequestInit);
  return { socket, stop, send, clock };
}

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe('the signing socket', () => {
  test('a POST to /sign returns the signature as uncached plain text, of exactly the bytes sent', async () => {
    const got: string[] = [];
    const world = await open(async payload => {
      got.push(decode(payload));
      return `SIG(${decode(payload)})`;
    });
    const answer = await world.send('/sign', { body: 'commit-bytes' });
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toContain('text/plain');
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(await answer.text()).toBe('SIG(commit-bytes)');
    expect(got).toEqual(['commit-bytes']);
    expect(world.clock.pending.size).toBe(0);
  });

  test('a request with no body signs the empty payload', async () => {
    const got: number[] = [];
    const world = await open(async payload => {
      got.push(payload.length);
      return 'EMPTY';
    });
    const answer = await world.send('/sign');
    expect(await answer.text()).toBe('EMPTY');
    expect(got).toEqual([0]);
  });

  test('any other path or method is a 404 and signs nothing', async () => {
    let signed = 0;
    const world = await open(async () => {
      signed += 1;
      return 'x';
    });
    expect((await world.send('/export', { body: 'x' })).status).toBe(404);
    expect((await world.send('/sign', { method: 'GET' })).status).toBe(404);
    expect((await world.send('/sign/extra', { body: 'x' })).status).toBe(404);
    expect(signed).toBe(0);
  });

  test('a signer that fails answers 503 with no body, and the slot is free again', async () => {
    let calls = 0;
    const world = await open(async () => {
      calls += 1;
      if (calls === 1) throw new Error('the key is locked');
      return 'second';
    });
    const failed = await world.send('/sign', { body: 'a' });
    expect(failed.status).toBe(503);
    expect(await failed.text()).toBe('');
    expect(await (await world.send('/sign', { body: 'b' })).text()).toBe('second');
  });

  test('one signing slot: a second peer while one is signing gets 503, then the slot frees', async () => {
    let release: (signature: string) => void = () => undefined;
    let entered: () => void = () => undefined;
    const inside = new Promise<void>(resolve => (entered = resolve));
    const world = await open(async payload => {
      if (decode(payload) === 'slow')
        return await new Promise<string>(resolve => {
          release = resolve;
          entered();
        });
      return 'fast';
    });
    const slow = world.send('/sign', { body: 'slow' });
    await inside;
    expect((await world.send('/sign', { body: 'other' })).status).toBe(503);
    release('slow-signature');
    expect(await (await slow).text()).toBe('slow-signature');
    expect(await (await world.send('/sign', { body: 'other' })).text()).toBe('fast');
  });

  test('a peer that stalls mid-body is cut off at the bound: 503, and the slot is free', async () => {
    const world = await open(async () => 'signed');
    let stall: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stall = controller;
        controller.enqueue(new TextEncoder().encode('part'));
      },
    });
    const stalled = world.send('/sign', { body, duplex: 'half' } as RequestInit);
    for (let waited = 0; world.clock.pending.size === 0 && waited < 200; waited += 1)
      await new Promise(resolve => setTimeout(resolve, 10));
    expect(world.clock.pending.size).toBe(1);
    world.clock.fire();
    stall?.close();
    expect((await stalled).status).toBe(503);
    expect(world.clock.pending.size).toBe(0);
    expect(await (await world.send('/sign', { body: 'next' })).text()).toBe('signed');
  });

  test('a chunked body past the limit is refused with 503 and never reaches the signer', async () => {
    let signed = 0;
    const world = await open(
      async () => {
        signed += 1;
        return 'x';
      },
      heldClock(),
      1024,
    );
    const chunks = [new Uint8Array(800).fill(1), new Uint8Array(800).fill(2)];
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = chunks.shift();
        if (next === undefined) controller.close();
        else controller.enqueue(next);
      },
    });
    const answer = await world.send('/sign', { body, duplex: 'half' } as RequestInit);
    expect(answer.status).toBe(503);
    expect(signed).toBe(0);
    expect(world.clock.pending.size).toBe(0);
  });

  test('a body of exactly the limit is signed', async () => {
    const world = await open(async payload => String(payload.length), heldClock(), 1024);
    expect(await (await world.send('/sign', { body: new Uint8Array(1024) })).text()).toBe('1024');
  });

  test('stopping removes the listener: nobody can sign afterwards, and a signature finished after stop is not returned', async () => {
    let release: (signature: string) => void = () => undefined;
    let entered: () => void = () => undefined;
    const inside = new Promise<void>(resolve => (entered = resolve));
    const world = await open(
      async () =>
        await new Promise<string>(resolve => {
          release = resolve;
          entered();
        }),
    );
    expect(statSync(world.socket).isSocket()).toBe(true);
    const inFlight = world.send('/sign', { body: 'x' }).then(
      response => response.status,
      () => 'closed',
    );
    await inside;
    const stopping = world.stop();
    release('late-signature');
    await stopping;
    expect([503, 'closed']).toContain(await inFlight);
    await expect(world.send('/sign', { body: 'y' })).rejects.toThrow();
  });
});
