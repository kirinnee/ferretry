import { describe, expect, test } from 'bun:test';
import { type FerretLookup, followFerret } from '../../../../cli/lib/stream/followed.ts';

/** A refusal shaped like the client's: an Error carrying the HTTP status. */
const refusal = (status: number, message: string): Error => Object.assign(new Error(message), { status });

const lookup = (answer: () => Promise<{ readonly id: string }>): FerretLookup => ({ get: answer });

describe('followFerret: which ferret `fy stream <ferret>` follows', () => {
  test('a callsign the daemon knows is followed by its id', async () => {
    const followed: string[] = [];
    const done = await followFerret(
      lookup(async () => ({ id: 'mx-1' })),
      'kraig',
      async id => {
        followed.push(id);
        return 'ok';
      },
    );
    expect(done).toBe('ok');
    expect(followed).toEqual(['mx-1']);
  });

  test('a reference the daemon does not list is still tried as typed (an archived ferret)', async () => {
    const followed: string[] = [];
    await followFerret(
      lookup(async () => {
        throw refusal(404, 'no ferret old-one');
      }),
      'old-one',
      async id => {
        followed.push(id);
      },
    );
    expect(followed).toEqual(['old-one']);
  });

  test("a stream refused as missing after an unknown reference says the daemon's own 'no ferret'", async () => {
    const run = followFerret(
      lookup(async () => {
        throw refusal(404, 'no ferret nosuch');
      }),
      'nosuch',
      async () => {
        throw new Error('WebSocket stream failed: the daemon refused the stream (HTTP 404)');
      },
    );
    await expect(run).rejects.toThrow('no ferret nosuch');
  });

  test('any other stream failure after an unknown reference is passed on as it is', async () => {
    const run = followFerret(
      lookup(async () => {
        throw refusal(404, 'no ferret nosuch');
      }),
      'nosuch',
      async () => {
        throw new Error('WebSocket stream failed: closed');
      },
    );
    await expect(run).rejects.toThrow('WebSocket stream failed: closed');
  });

  test('a stream failure for a known ferret is passed on, even a 404', async () => {
    const run = followFerret(
      lookup(async () => ({ id: 'mx-1' })),
      'kraig',
      async () => {
        throw new Error('the daemon refused the stream (HTTP 404)');
      },
    );
    await expect(run).rejects.toThrow('(HTTP 404)');
  });

  test('a lookup refusal other than 404, or one that is not an Error, is passed on', async () => {
    const follow = async (): Promise<void> => undefined;
    await expect(
      followFerret(
        lookup(async () => {
          throw refusal(500, 'daemon broke');
        }),
        'x',
        follow,
      ),
    ).rejects.toThrow('daemon broke');
    await expect(
      followFerret(
        lookup(async () => {
          throw { status: 404 };
        }),
        'x',
        follow,
      ),
    ).rejects.toEqual({ status: 404 });
    await expect(
      followFerret(
        lookup(async () => {
          throw 'not an object';
        }),
        'x',
        follow,
      ),
    ).rejects.toBe('not an object');
  });
});
