import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { type LoginsApi, LoginsPort, LoginsUsedBy } from '../../../../contract/index.ts';
import daemon from '../../../../daemon/index.ts';
import { emptyVault } from '../../../support/fake-vault.ts';

/** From when ferrets move by themselves, through the whole Logins half: its files, its own state, its notices job and the port the Warden reads. */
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
        .find({ keyPrefix: 'logins.moves-allowed', state: ['open', 'answered', 'dismissed', 'archived'] })
    ).rows;
  return { host, lines, jobsUnderMoves, answers: async () => await answers() };
};
/** Two looks: the notice waits one for the plugin that knows whether background jobs hold a move, and here nobody does. */
const looks = async (host: Awaited<ReturnType<typeof boot>>['host']): Promise<void> => {
  await host.runJob('logins.notices');
  await host.runJob('logins.notices');
};
const TWO = {
  home: { harness: 'claude-code', store: 'host' },
  work: { harness: 'claude-code', store: 'ferretry', allowAutoMove: true },
};

const SAID = { logins: { home: 'unset', work: 'yes' }, addresses: { home: '', work: '' } } as const;

describe('from when ferrets move by themselves', () => {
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

  test('a computer that has logins: an hour after the notice stands, and a yes in words is told apart', async () => {
    const { host, answers } = await boot(TWO);
    expect(await answers()).toEqual(SAID);
    await looks(host);
    const from = host.clock.nowMs() + HOUR;
    expect(await answers()).toEqual({ ...SAID, from });
    await host.clock.advance(milliseconds(5 * 60_000));
    await host.runJob('logins.notices');
    expect((await answers()).from).toBe(from);
  });

  test.each([
    ['switched off', false],
    ['not up yet', undefined],
  ] as const)(
    'with the Agenda %s no page shows the notice: it does not stand, no hour begins, and both do once it is on',
    async (_name, on) => {
      const agenda: { on: boolean | undefined } = { on };
      const { host, lines, answers } = await boot(TWO, agenda);
      await host.runJob('logins.notices');
      await host.clock.advance(milliseconds(3 * HOUR));
      await host.runJob('logins.notices');
      expect([await lines(), await answers()]).toEqual([[], SAID]);
      agenda.on = true;
      await host.runJob('logins.notices');
      expect((await lines()).map(line => line.state)).toEqual(['open']);
      expect(await answers()).toEqual({ ...SAID, from: host.clock.nowMs() + HOUR });
    },
  );

  test('a gateway among the variables of a token login is told from the maker, and is the same place as an `address` that names it', async () => {
    const GATE = 'https://gateway.example.com';
    const token = { harness: 'claude-code', store: 'environment', provider: 'anthropic' };
    const { host, answers } = await boot({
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
    // The notice goes by the same one: each has one to swap with here, so all four are named and none apart.
    await looks(host);
    expect((await answers()).from).toBeDefined();
  });

  test('a computer with no login at its first look has no hour, and a login that comes later is no reason for one', async () => {
    // Also with the Agenda off: nobody was using a login, so there is nothing to be told of first.
    const fresh = await boot({}, { on: false });
    await fresh.host.runJob('logins.notices');
    fresh.host.setConfig('logins', TWO);
    expect(await fresh.answers()).toEqual({ ...SAID, from: 0, jobsFrom: 0 });
    await fresh.host.runJob('logins.notices');
    expect((await fresh.answers()).from).toBe(0);
  });

  test('background jobs may be stopped an hour after that was said, not while only the moves were', async () => {
    const { host, answers, jobsUnderMoves } = await boot(TWO);
    await looks(host);
    expect((await answers()).jobsFrom).toBeUndefined();
    await host.clock.advance(milliseconds(2 * HOUR));
    jobsUnderMoves?.(async () => ({ says: 'unset', minutes: 5 }));
    await host.runJob('logins.notices');
    const now = host.clock.nowMs();
    expect(await answers()).toMatchObject({ from: now - HOUR, jobsFrom: now + HOUR });
  });

  test('a computer whose only login could go nowhere is no fresh one: its first look says nothing, and a second login gets the hour', async () => {
    const one = await boot({ home: TWO.home });
    await one.host.runJob('logins.notices');
    expect((await one.answers()).from).toBeUndefined();
    one.host.setConfig('logins', TWO);
    expect((await one.answers()).from).toBeUndefined();
    await one.host.runJob('logins.notices');
    expect((await one.answers()).from).toBe(one.host.clock.nowMs() + HOUR);
  });
});
