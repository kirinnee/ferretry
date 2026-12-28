/**
 * What the Board's scheduler asks the REAL Usage daemon half once (`UsageApi.spentToday`): today's cost in some folders, by
 * whole path segment, or `unknown` and why. A day with nothing in the folder is zero; a question that cannot be answered is
 * never zero.
 */
import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId, T0 } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { UsagePort } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';

const host = async (ferrets: FakeFerrets) =>
  await testHost({
    plugins: [usage],
    clock: fixedClock('2026-11-07T13:00:00.000Z'),
    fakes: {
      ferrets,
      conversation: fakeConversation(),
      logins: fakeLogins([sampleLogin('work')]),
      vault: new FakeVault(),
    },
  });

const finished = (ferrets: FakeFerrets, name: string, folder: string): void => {
  const id = ferretId(name);
  ferrets.add({ id, state: 'stopped', login: 'work', folder });
  ferrets.setTurnUsage(id, [{ turn: 1, at: T0, model: 'claude-sonnet-4-5', inputTokens: 1_000, outputTokens: 1_000 }]);
};

describe('UsageApi.spentToday over the real index', () => {
  test('should add the sessions in a folder and below it, and leave a sibling that shares the prefix out', async () => {
    const ferrets = new FakeFerrets();
    finished(ferrets, 'a', '/work/p');
    finished(ferrets, 'b', '/work/p/.worktrees/w1');
    finished(ferrets, 'c', '/work/project2');
    const h = await host(ferrets);
    await h.runJob('usage-ingest');
    const api = h.provided(UsagePort);

    const project = await api.spentToday({ folders: ['/work/p'], tz: 'UTC' });
    const sibling = await api.spentToday({ folders: ['/work/project2'], tz: 'UTC' });
    const everything = await api.spentToday({ tz: 'UTC' });

    // The catalog is empty, so no session is priced: each one is counted as unpriced, and none as free.
    const named = (...ids: string[]) => ids.map(session => ({ session }));
    expect(project).toEqual({ micros: 0, unpriced: 2, noPrice: named('a', 'b') });
    expect(sibling).toEqual({ micros: 0, unpriced: 1, noPrice: named('c') });
    expect(everything).toEqual({ micros: 0, unpriced: 3, noPrice: named('a', 'b', 'c') });
    await h.stop();
  });

  test('should say a folder nobody worked in spent nothing, and a question it cannot read is unknown', async () => {
    const h = await host(new FakeFerrets());
    const api = h.provided(UsagePort);

    expect(await api.spentToday({ folders: ['/nowhere'], tz: 'UTC' })).toEqual({ micros: 0, unpriced: 0 });
    expect(await api.spentToday({ folders: ['relative'], tz: 'UTC' })).toEqual({
      unknown: '"relative" is not an absolute folder',
    });
    await h.stop();
  });
});
