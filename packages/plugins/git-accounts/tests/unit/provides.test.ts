import { expect, test } from 'bun:test';
import { gitAccountsProvides } from '../../daemon/provides.ts';

const got = async (value: Promise<unknown>): Promise<unknown> => await value;

test('what git-accounts lends forwards every call, with its arguments, to the service that owns it', async () => {
  const seen: unknown[][] = [];
  const said =
    (name: string, answer: unknown = name) =>
    async (...args: unknown[]) => {
      seen.push([name, ...args]);
      return answer;
    };
  const service = {
    list: said('list'),
    api: said('api'),
    jobLog: said('jobLog'),
    picture: said('picture'),
    run: said('run'),
    mergePull: said('mergePull'),
    enqueuePull: said('enqueuePull'),
    recordKeys: said('recordKeys'),
  };
  const provided = gitAccountsProvides(
    service as never,
    { agentSocket: said('agentSocket') } as never,
    { knownHostsFile: said('knownHostsFile') } as never,
    {
      reviewed: said('mergeReviewed', true),
      mergedByPerson: said('mergedByPerson'),
      mergedAtGithub: said('mergedAtGithub'),
    } as never,
  );
  const call = { path: '/x' } as never;
  expect(await got(provided.list())).toBe('list');
  expect(await got(provided.api('a' as never, call))).toBe('api');
  expect(await got(provided.jobLog('a' as never, 'j' as never, {} as never))).toBe('jobLog');
  expect(await got(provided.picture('a' as never, 'f' as never))).toBe('picture');
  expect(await got(provided.run('a' as never, {} as never))).toBe('run');
  expect(await got(provided.mergePull('a' as never, {} as never))).toBe('mergePull');
  expect(await got(provided.enqueuePull('a' as never, {} as never))).toBe('enqueuePull');
  expect(await got(provided.recordKeys('a' as never, {} as never))).toBe('recordKeys');
  expect(await got(provided.agentSocket('a' as never, 'p'))).toBe('agentSocket');
  expect(await got(provided.knownHostsFile())).toBe('knownHostsFile');
  expect(await got(provided.mergeReviewed({} as never))).toBe(true);
  expect(await got(provided.mergedByPerson({} as never))).toBe('mergedByPerson');
  expect(await got(provided.mergedAtGithub({} as never))).toBe('mergedAtGithub');
  expect(seen.map(entry => entry[0])).toEqual([
    'list',
    'api',
    'jobLog',
    'picture',
    'run',
    'mergePull',
    'enqueuePull',
    'recordKeys',
    'agentSocket',
    'knownHostsFile',
    'mergeReviewed',
    'mergedByPerson',
    'mergedAtGithub',
  ]);
  // The one setting it lends reads the person's choice and holds nothing secret.
  expect(await provided.lookSetting?.()).toBe('unknown');
});

test('the setting it lends is what the person chose; a read that fails is not known, never On', async () => {
  const lent = (looks: () => 'on' | 'ask' | 'off' | 'unknown') =>
    gitAccountsProvides({} as never, {} as never, {} as never, {} as never, looks);
  expect(await lent(() => 'on').lookSetting?.()).toBe('on');
  expect(
    await lent(() => {
      throw new Error('settings gone');
    }).lookSetting?.(),
  ).toBe('unknown');
});
