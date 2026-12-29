/** What of a profile is not used beside its login: said at the start of the runtime, and once on the agenda. */
import { describe, expect, it } from 'bun:test';
import type { LoginPlace } from '@ferretry/plugin-logins/contract';
import { AskConflictError } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { notUsedSentence } from '../../../contract/left-key.ts';
import { type AccountModelDocument, parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import { endNoticeWhenSettled, noticeLeftOut } from '../../../daemon/lib/service/left-key-notice.ts';
import { twoHarnessWorld, wrapperText } from '../../support/two-harness-world.ts';

const LEFT = ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'];
const ADDRESS = ['ANTHROPIC_BASE_URL'];
const row = (profile: string, leftOut: readonly string[], place: LoginPlace = 'signed-in') => ({
  profile,
  credential: { id: 'mine' },
  beside: { place, leftOut: [...leftOut], takenOut: [], kept: [] },
});
const said = (leftOut: readonly string[], place: 'signed-in' | 'nobody' | 'own-address' = 'signed-in') =>
  notUsedSentence({ profile: 'work', login: 'mine', beside: { place, leftOut } });
const raises = (fails?: Error, open: readonly string[] = []) => {
  const closed: unknown[][] = [];
  const seen: { input: { title: string; why: string; context?: string }; meta: { requestId: string } }[] = [];
  const raise = async (input: never, meta: never) => {
    seen.push({ input, meta });
    if (fails !== undefined) throw fails;
    return 'ask' as never;
  };
  const find = async ({ key }: { key: string }) => ({ rows: open.includes(key) ? [{ id: key }] : [], next: null });
  const close = async (...how: unknown[]) => void closed.push(how);
  return { seen, closed, asks: { raise, find, close } as never };
};

describe('a gateway of a profile that is not used', () => {
  it('should be named with the profile, the login and the way that works', () => {
    expect(said(LEFT)).toBe(
      'The profile "work" has ANTHROPIC_API_KEY and the address of a gateway. They are not used: Claude Code can send the account of this login in place of that key, and an account goes to its maker only. To use the gateway with this key, change the name of the key there to ANTHROPIC_AUTH_TOKEN. If the gateway then refuses it, let apiKeyHelper print the key instead.',
    );
    const way =
      'the login "mine" is for an account, and an account goes to its maker only. To use a gateway with it, open Settings › Logins › mine and put the address of the gateway into Address.';
    for (const place of ['signed-in', 'nobody'] as const)
      expect(said(ADDRESS, place)).toBe(`Of the profile "work" ANTHROPIC_BASE_URL is not used: ${way}`);
    expect(said(['model_provider', 'model_providers.theirs.base_url'])).toBe(
      `Of the profile "work" model_provider and model_providers.theirs.base_url are not used: ${way}`,
    );
    expect(said(['--settings'])).toStartWith('Of the profile "work" --settings (everything in it) is not used:');
    // Somebody chose where that login goes.
    for (const leftOut of [LEFT, ADDRESS]) expect(said(leftOut, 'own-address')).toBeUndefined();
    expect(said([])).toBeUndefined();
    expect(notUsedSentence({ profile: 'work', login: 'mine' })).toBeUndefined();
  });

  it('should be said by the launch file before the tool starts, and by no other launch file', async () => {
    const textWith = async (
      env: Record<string, string>,
      harness: 'claude' | 'codex' = 'claude',
      document: Record<string, unknown> = { env },
    ) => {
      const model = parseAccountModel({
        version: 1,
        credentials: { mine: { harness, store: 'host' } },
        components: { settings: { own: { harness, document } } },
        profiles: { default: { layers: ['settings/own'] } },
        runtimes: { work: { credential: 'mine', profile: 'default' } },
      } as unknown as AccountModelDocument);
      const { service, plans } = twoHarnessWorld({
        wrappersCurrent: async () => false,
        signInKinds: async () => ({ mine: 'account' as const }),
        document: async () => ({
          format: 'present',
          model,
          revision: 'rev',
          unreadable: [],
          stoodInLogins: [],
          documents: () => [],
        }),
      });
      await service.publishFromFiles();
      return wrapperText(plans[0] as never, 'work');
    };
    const address = { ANTHROPIC_BASE_URL: 'https://gateway.example' };
    const said = await textWith({ ...address, ANTHROPIC_API_KEY: 'not-needed' });
    const at = said.indexOf(
      'echo \'ferretry: The profile "default" has ANTHROPIC_API_KEY and the address of a gateway.',
    );
    expect(at).toBeGreaterThan(said.indexOf('unset FY_LAUNCH_HOME'));
    expect(at).toBeLessThan(said.lastIndexOf('exec '));
    expect(await textWith(address)).toContain(
      'echo \'ferretry: Of the profile "default" ANTHROPIC_BASE_URL is not used: the login "mine" is for an account,',
    );
    // To the terminal and never into what a script reads; no address in it, for that may hold a name and a password.
    expect((await textWith(address)).split('\n').find(line => line.includes('Of the profile'))).toEndWith("' >&2");
    expect((await textWith(address)).split('\n').find(line => line.includes('Of the profile'))).not.toContain(
      'example',
    );
    expect(await textWith({}, 'codex', { openai_base_url: 'https://name:word@gateway.example/v1' })).toContain(
      'echo \'ferretry: Of the profile "default" openai_base_url is not used: the login "mine" is for an account,',
    );
    for (const env of [{}, { ...address, ANTHROPIC_AUTH_TOKEN: 'not-needed' }])
      expect(await textWith(env)).not.toContain('not used');
  });

  it('should be one notice for all profiles, under one name for life', async () => {
    const { seen, asks } = raises();
    await noticeLeftOut(asks, [
      row('two', LEFT),
      row('one', LEFT),
      row('one', LEFT),
      row('three', ADDRESS),
      row('four', []),
      row('five', ADDRESS, 'own-address'),
    ]);
    expect(seen).toHaveLength(1);
    const { title, why, context = '' } = seen[0]?.input ?? {};
    expect(title).toBe('The gateways of 3 profiles are not used');
    expect(why).toBe(
      'A gateway in a profile is not used: its login is for an account. What to change stands below, for each profile.',
    );
    const lines = context.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('Settings › Logins › mine');
    expect(lines.slice(1).every(line => line.includes('ANTHROPIC_AUTH_TOKEN'))).toBeTrue();
    expect(seen[0]?.meta.requestId).toBe('runtimes.left-key');
    const wordsFor = async (...rows: Parameters<typeof noticeLeftOut>[1]) => {
      const one = raises();
      await noticeLeftOut(one.asks, rows);
      return { title: one.seen[0]?.input.title, why: one.seen[0]?.input.why };
    };
    const way = 'its login is for an account. To use a gateway, put its address on the login, under Settings › Logins.';
    expect(await wordsFor(row('one', ADDRESS))).toEqual({
      title: 'The gateway of "one" is not used',
      why: `A gateway in a profile is not used: ${way}`,
    });
    expect(await wordsFor(row('one', ['--settings']))).toEqual({
      title: 'Settings of "one" are not used',
      why: `Settings in a profile are not used: ${way}`,
    });
    expect((await wordsFor(row('one', ['--settings']), row('two', ADDRESS))).title).toBe(
      'Settings of 2 profiles are not used',
    );
    // A name that is too long for a title, or reads like an id, stands below only.
    for (const name of ['the-long-name-of-the-gateway-at-work', 'mxko2u9z-c3d4b16d'])
      expect((await wordsFor(row(name, ADDRESS))).title).toBe('The gateway of a profile is not used');
  });

  it('should keep the rules of a notice with the longest names and with more profiles than fit', async () => {
    const asks = new StubAsksV2();
    await noticeLeftOut(
      asks,
      Array.from({ length: 80 }, (_one, at) => row(`${'long-'.repeat(12)}${String(at)}`, at === 0 ? LEFT : ADDRESS)),
    );
    const [open] = (await asks.find({ state: ['open'] })).rows;
    if (open === undefined) throw new Error('no notice');
    expect(open.title).toBe('The gateways of 80 profiles are not used');
    const lines = (await asks.show(open.id))?.context?.split('\n') ?? [];
    expect(lines.at(-1)).toBe('…');
    for (const line of lines.slice(0, -1)) expect(line).toEndWith('.');
    // Put right: it goes, and a second look finds nothing to close.
    await endNoticeWhenSettled(asks, [row('one', [])]);
    await endNoticeWhenSettled(asks, [row('one', [])]);
    expect((await asks.find({ state: ['open'] })).rows).toEqual([]);
  });

  it('should go by itself when nothing is left out any more, and not before', async () => {
    const { seen, closed, asks } = raises(undefined, ['runtimes.left-key']);
    await endNoticeWhenSettled(asks, [row('one', ADDRESS), row('two', [])]);
    await endNoticeWhenSettled(asks, [row('one', [], 'unclear')]);
    expect(closed).toEqual([]);
    // The address stands on the login now; the other profile names none any more.
    await endNoticeWhenSettled(asks, [row('one', ADDRESS, 'own-address'), row('two', [])]);
    expect(closed).toEqual([
      ['runtimes.left-key', { reason: 'withdrawn' }, { requestId: 'runtimes.left-key.close:ask' }],
    ]);
    // The same after a start, for a change that was made while nobody looked.
    await noticeLeftOut(asks, [row('two', [])]);
    expect(closed).toHaveLength(2);
    await endNoticeWhenSettled(undefined, []);
    await endNoticeWhenSettled(raises().asks, []);
    expect(seen).toEqual([]);
  });

  it('should be none where nothing is left out or there is no agenda, stand when it was said before, and fail for any other reason', async () => {
    const { seen, asks } = raises();
    await noticeLeftOut(asks, [row('one', []), { profile: 'two', credential: { id: 'mine' } }]);
    await noticeLeftOut(undefined, [row('one', LEFT)]);
    expect(seen).toEqual([]);
    await noticeLeftOut(raises(new AskConflictError('runtimes.left-key')).asks, [row('one', LEFT)]);
    await expect(noticeLeftOut(raises(new Error('no')).asks, [row('one', LEFT)])).rejects.toThrow('no');
  });
});
