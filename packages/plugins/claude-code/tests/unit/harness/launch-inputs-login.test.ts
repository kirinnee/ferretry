/** What a start takes of the settings items beside its login (`daemon/harness/parts/launch-settings.ts`). */
import { expect, test } from 'bun:test';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import type { LaunchStanding } from '@ferretry/plugin-logins/contract';
import { launchInputs } from '../../../daemon/harness/parts/launch-settings.ts';

const PLACE = 'https://gateway.example';
const inputs = async (env: Record<string, string>, standing: LaunchStanding | undefined) => {
  const items = new Map([['work', { settings: { env } }]]);
  const core = {
    deps: {
      selected: async () => ({ settings: new Set(['work']), hooks: new Set() }),
      config: { file: () => undefined, collection: () => items },
      ...(standing === undefined ? {} : { loginStanding: async () => standing }),
    },
  };
  return (await launchInputs(core as never, 'one', 'mine')).settings.get('work')?.settings.env;
};
const keyed = { ANTHROPIC_BASE_URL: PLACE, ANTHROPIC_API_KEY: 'made-up' };

test('nothing is started where nobody can tell what the login is and an address waits on it', async () => {
  const unclear = { place: 'unclear', login: 'mine' } as const;
  const failed = await inputs(keyed, unclear).catch((error: unknown) => error);
  expect(failed).toBeInstanceOf(LaunchRefusal);
  expect(String(failed)).toContain('Ferretry cannot tell what login "mine" is signed in with');
  expect(await inputs({ ANTHROPIC_MODEL: 'one' }, unclear)).toEqual({ ANTHROPIC_MODEL: 'one' });
});

test('a key of the profile goes with its address where nobody is signed in, and neither does beside an account', async () => {
  expect(await inputs(keyed, { place: 'nobody' })).toEqual(keyed);
  expect(await inputs(keyed, { place: 'signed-in' })).toEqual({});
  expect(await inputs(keyed, undefined)).toEqual(keyed);
});
