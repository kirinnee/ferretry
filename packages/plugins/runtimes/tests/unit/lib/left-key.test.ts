/** A profile's gateway key that does not count: said at the start of the runtime, and once on the agenda. */
import { describe, expect, it } from 'bun:test';
import { AskConflictError } from '@ferretry/core-asks/contract/v2';
import { leftKeySentence } from '../../../contract/left-key.ts';
import { type AccountModelDocument, parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import { noticeLeftKeys } from '../../../daemon/lib/service/left-key-notice.ts';
import { twoHarnessWorld, wrapperText } from '../../support/two-harness-world.ts';

const LEFT = ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'];
const row = (profile: string, leftOut: readonly string[]) => ({
  profile,
  beside: { place: 'signed-in' as const, leftOut: [...leftOut], takenOut: [], kept: [] },
});
const raises = (fails?: Error) => {
  const seen: { input: { title: string; why: string }; meta: { requestId: string } }[] = [];
  const raise = async (input: never, meta: never) => {
    seen.push({ input, meta });
    if (fails !== undefined) throw fails;
    return 'ask' as never;
  };
  return { seen, asks: { raise } as never };
};

describe('a gateway key that is left out', () => {
  it('should be named with the profile and the way that works, and only that key', () => {
    expect(leftKeySentence('work', LEFT)).toBe(
      'The profile "work" has ANTHROPIC_API_KEY and the address of a gateway. They are not used: Claude Code can send the account of this login in place of that key, and an account goes to its maker only. To use the gateway with this key, change the name of the key there to ANTHROPIC_AUTH_TOKEN. If the gateway then refuses it, let apiKeyHelper print the key instead.',
    );
    expect(leftKeySentence('work', ['ANTHROPIC_BASE_URL'])).toBeUndefined();
  });

  it('should be said by the launch file before the tool starts, and by no other launch file', async () => {
    const textWith = async (env: Record<string, string>) => {
      const model = parseAccountModel({
        version: 1,
        credentials: { mine: { harness: 'claude', store: 'host' } },
        components: { settings: { own: { harness: 'claude', document: { env } } } },
        profiles: { default: { layers: ['settings/own'] } },
        runtimes: { work: { credential: 'mine', profile: 'default' } },
      } as unknown as AccountModelDocument);
      const { service, plans } = twoHarnessWorld({
        wrappersCurrent: async () => false,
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
    for (const env of [address, { ...address, ANTHROPIC_AUTH_TOKEN: 'not-needed' }])
      expect(await textWith(env)).not.toContain('address of a gateway');
  });

  it('should be one notice for all profiles, under one name for life', async () => {
    const { seen, asks } = raises();
    await noticeLeftKeys(asks, [
      row('two', LEFT),
      row('one', LEFT),
      row('one', LEFT),
      row('three', ['ANTHROPIC_BASE_URL']),
    ]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.input.title).toBe('The gateway of these profiles "one", "two" is not used any more');
    expect(seen[0]?.input.why.split('\n')).toHaveLength(2);
    expect(seen[0]?.meta.requestId).toBe('runtimes.left-key');
    const alone = raises();
    await noticeLeftKeys(alone.asks, [row('one', LEFT)]);
    expect(alone.seen[0]?.input.title).toBe('The gateway of the profile "one" is not used any more');
  });

  it('should be none where nothing is left out or there is no agenda, stand when it was said before, and fail for any other reason', async () => {
    const { seen, asks } = raises();
    await noticeLeftKeys(asks, [row('one', []), { profile: 'two' }]);
    await noticeLeftKeys(undefined, [row('one', LEFT)]);
    expect(seen).toEqual([]);
    await noticeLeftKeys(raises(new AskConflictError('runtimes.left-key')).asks, [row('one', LEFT)]);
    await expect(noticeLeftKeys(raises(new Error('no')).asks, [row('one', LEFT)])).rejects.toThrow('no');
  });
});
