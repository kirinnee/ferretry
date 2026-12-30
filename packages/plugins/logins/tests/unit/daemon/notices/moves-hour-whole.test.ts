import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { type LoginsApi, LoginsPort, LoginsUsedBy } from '../../../../contract/index.ts';
import daemon from '../../../../daemon/index.ts';
import { emptyVault } from '../../../support/fake-vault.ts';

/** What the Warden is told of automatic moves, through the whole Logins half: its files, its own state, its notices job and the port the Warden reads. */
const HOUR = 3_600_000;
const open: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const host of open.splice(0)) await host.stop();
});

/** `agenda`: whether the Agenda is on; `undefined`: it is not up yet, or the build has none. */
const boot = async (logins: Record<string, unknown>, agenda: { on: boolean | undefined } = { on: true }) => {
  let port: LoginsApi | undefined;
  const runtimes = implementDaemon(
    definePlugin({
      id: 'runtimes',
      title: 'Runtimes',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: ['runtime'],
      needs: { logins: LoginsPort },
      hooks: { takes: [{ hook: LoginsUsedBy, key: 'runtimes' }] },
    }),
    {
      build: (ctx: { needs: { logins: LoginsApi } }) => {
        port = ctx.needs.logins;
        return { hooks: { 'logins.used-by:runtimes': { of: () => [] } } };
      },
    } as never,
  );
  const asks = new StubAsksV2Store();
  const host = await testHost({
    plugins: [daemon, runtimes],
    fakes: { gate: new FakeGate(), vault: emptyVault() },
    uses: { asks: asks.view('logins') },
    config: { logins },
    pluginInventory: () => [
      { id: 'logins', version: '5.0.0', core: false, on: true },
      ...(agenda.on === undefined ? [] : [{ id: 'agenda', version: '5.0.0', core: false, on: agenda.on }]),
    ],
  });
  open.push(host);
  if (port === undefined) throw new Error('nobody was handed the logins');
  const { autoMoveAnswers: answers, jobsUnderMoves } = port;
  const lines = async () =>
    (
      await asks
        .view('logins')
        .find({ keyPrefix: 'logins.moves-', state: ['open', 'answered', 'dismissed', 'archived'] })
    ).rows;
  return { host, lines, jobsUnderMoves, answers: async () => await answers() };
};
const TWO = {
  home: { harness: 'claude-code', store: 'host' },
  work: { harness: 'claude-code', store: 'ferretry', allowAutoMove: true },
};

const SAID = {
  logins: { home: 'unset', work: 'yes' },
  addresses: { home: '', work: '' },
  from: 0,
  jobsFrom: 0,
} as const;

describe('what ferrets may do by themselves, through the whole Logins half', () => {
  test('the list a person sees is answered by the whole half, each login with its switch as its file in effect has it', async () => {
    const { host } = await boot({ ...TWO, out: { harness: 'claude-code', store: 'ferretry', allowAutoMove: false } });
    const listed = await host.request('GET', '/v1/logins');
    expect(listed.status).toBe(200);
    const { logins } = JSON.parse(listed.body) as { logins: { id: string; allowAutoMove?: boolean }[] };
    expect(Object.fromEntries(logins.map(login => [login.id, login.allowAutoMove ?? false]))).toEqual({
      home: true,
      work: true,
      out: false,
    });
  });

  test('a login nobody answered for is allowed at once, and a yes in words is told apart: no hour, no notice, whatever the Agenda does', async () => {
    for (const on of [true, false, undefined]) {
      const { host, lines, answers } = await boot(TWO, { on });
      expect(await answers()).toEqual(SAID);
      await host.runJob('logins.notices');
      await host.clock.advance(milliseconds(3 * HOUR));
      await host.runJob('logins.notices');
      expect([await lines(), await answers()]).toEqual([[], SAID]);
    }
  });

  test('a login taken out in its file stays out, and so does one whose file is not in effect', async () => {
    const { answers } = await boot({
      ...TWO,
      out: { harness: 'claude-code', store: 'ferretry', allowAutoMove: false },
    });
    expect(Object.keys((await answers()).logins)).toEqual(['home', 'work']);
  });

  test('a gateway among the variables of a token login is told from the maker, and is the same place as an `address` that names it', async () => {
    const GATE = 'https://gateway.example.com';
    const token = { harness: 'claude-code', store: 'environment', provider: 'anthropic' };
    const { answers } = await boot({
      own: { harness: 'claude-code', store: 'host' },
      token: { ...token, token: '${secret:CLAUDE_TOKEN_ONE}' },
      gateway: {
        ...token,
        token: '${secret:CLAUDE_TOKEN_TWO}',
        env: { ANTHROPIC_BASE_URL: GATE },
      },
      signed: { harness: 'claude-code', store: 'ferretry', address: GATE },
    });
    expect((await answers()).addresses).toEqual({ own: '', token: '', gateway: GATE, signed: GATE });
  });

  test('the Warden may still hand over its question about background jobs: nothing keeps it, and nothing is raised for it', async () => {
    const { host, lines, jobsUnderMoves } = await boot(TWO);
    jobsUnderMoves?.(async () => ({ says: 'unset', minutes: 5 }));
    await host.runJob('logins.notices');
    expect(await lines()).toEqual([]);
  });
});
