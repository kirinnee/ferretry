import { afterEach, expect, test } from 'bun:test';
import { FREE_PORT_TRIES, isAddressInUse, pickFreePort, startOnFreePort } from '../../../testing/free-port.ts';

type Server = ReturnType<typeof Bun.serve>;
const held: Server[] = [];
afterEach(async () => {
  await Promise.all(held.splice(0).map(async server => await server.stop(true)));
});

const bind = (port: number): Server => {
  const server = Bun.serve({ hostname: '127.0.0.1', port, fetch: () => new Response('') });
  held.push(server);
  return server;
};

/** A picker whose first `taken` ports are grabbed by another process the moment they are handed out. */
const racing = (taken: number) => {
  const handed: number[] = [];
  const pick = async () => {
    const port = await pickFreePort();
    handed.push(port);
    if (handed.length <= taken) bind(port);
    return port;
  };
  return { handed, pick };
};

test('a port taken between the pick and the bind is retried on a fresh one', async () => {
  const race = racing(1);
  const server = await startOnFreePort(bind, { pick: race.pick });
  expect(race.handed).toHaveLength(2);
  expect(server.port).toBe(race.handed[1]);
  expect(server.port).not.toBe(race.handed[0]);
});

test('an error that is not "port in use" is not retried', async () => {
  const race = racing(0);
  await expect(
    startOnFreePort(
      () => {
        throw new Error('config refused');
      },
      { pick: race.pick },
    ),
  ).rejects.toThrow('config refused');
  expect(race.handed).toHaveLength(1);
});

test('every try taken: the error names the tries and the ports', async () => {
  const race = racing(FREE_PORT_TRIES);
  const failure = await startOnFreePort(bind, { pick: race.pick }).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  expect(race.handed).toHaveLength(FREE_PORT_TRIES);
  const message = (failure as Error).message;
  expect(message).toContain(`${FREE_PORT_TRIES} tries`);
  for (const port of race.handed) expect(message).toContain(String(port));
});

test('the in-use error is recognised in Bun, node and errno spellings', () => {
  expect(isAddressInUse(new Error('Failed to start server. Is port 35059 in use?'))).toBe(true);
  expect(isAddressInUse(new Error('listen EADDRINUSE: address already in use 127.0.0.1:35059'))).toBe(true);
  expect(isAddressInUse(Object.assign(new Error('x'), { code: 'EADDRINUSE' }))).toBe(true);
  expect(isAddressInUse(new Error('config refused'))).toBe(false);
});
