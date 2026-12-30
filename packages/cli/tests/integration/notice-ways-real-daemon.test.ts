import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE FACTS THE ITEM PAGE DECIDES THE WAYS BY, as a REAL daemon writes them: the quiet line about automatic moves and the sign-in asked for ahead of time
 * (Logins' Request) are raised by the real services over the real Asks store, and what is read back here is what `waysOf`
 * (`plugins/agenda/app/features/agenda/ask-renderers.tsx`, its own rows) is told: the raiser, who raised it, the exact key (none for the Request) and the
 * Request's problem key. If a raise ever changes one of them, this row says so; the rows of `waysOf` hold the same words.
 */

setDefaultTimeout(240_000);

const login = 'harness: claude-code\nstore: ferretry\n';
const credential = (expiresAt: number): string =>
  JSON.stringify({ claudeAiOauth: { accessToken: 'test-access', refreshToken: 'test-refresh', expiresAt } });
const FAR = 4_102_444_800_000;

interface Row {
  readonly id: string;
  readonly title: string;
  readonly raiser?: string;
  readonly raisedBy?: string;
  readonly raiseKey?: string | null;
}

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon(
    [],
    {
      'config/logins/home.yaml': login,
      'config/logins/work.yaml': login,
      'config/logins/la.yaml': login,
      'state/logins/credentials/home/.credentials.json': credential(FAR),
      'state/logins/credentials/work/.credentials.json': credential(FAR),
      // Ends in 25 minutes: asked for ahead of time (under 30), and under no ferret.
      'state/logins/credentials/la/.credentials.json': credential(Date.now() + 25 * 60_000),
    },
    {
      workOn: true,
      background: true,
      programs: { claude: '#!/bin/sh\nexit 0\n' },
    },
  );
});
afterAll(async () => {
  await daemon?.dispose();
});

const rows = async (): Promise<readonly Row[]> =>
  (JSON.parse((await daemon.call('GET', '/v1/agenda/asks?in=me')).text) as { readonly rows: readonly Row[] }).rows;

/** The asks as the item page reads them, whole (the list's rows do not carry the raise key): the first one that `want` takes. */
const found = async (want: (ask: Row) => boolean): Promise<Row | undefined> => {
  for (const until = Date.now() + 200_000; Date.now() < until; await Bun.sleep(1_000)) {
    for (const row of await rows()) {
      const ask = JSON.parse((await daemon.call('GET', `/v1/agenda/asks/${row.id}`)).text) as Row;
      if (want(ask)) return ask;
    }
  }
  return undefined;
};

describe('the items of Logins that get a way beside their words, raised on a real daemon', () => {
  it('the line about automatic moves: raised by Logins, by the program, under the exact key', async () => {
    const row = await found(each => each.title === 'Ferrets may now move between your logins');
    expect({ raiser: row?.raiser, raisedBy: row?.raisedBy, raiseKey: row?.raiseKey }).toEqual({
      raiser: 'logins',
      raisedBy: 'daemon',
      raiseKey: 'logins.moves-allowed',
    });
  });

  it('the sign-in asked for ahead of time: raised by Logins, by the program, with no key, and the problem key says which Request it is', async () => {
    const row = await found(each => each.raiser === 'logins' && (each.raiseKey ?? null) === null);
    expect({ raiser: row?.raiser, raisedBy: row?.raisedBy, raiseKey: row?.raiseKey ?? null }).toEqual({
      raiser: 'logins',
      raisedBy: 'daemon',
      raiseKey: null,
    });
    const read = JSON.parse((await daemon.call('GET', `/v1/agendas/${row?.id ?? ''}`)).text) as {
      readonly request?: { readonly problemKey?: string };
    };
    expect(read.request?.problemKey).toBe('signin:renewals:machine');
  });
});
