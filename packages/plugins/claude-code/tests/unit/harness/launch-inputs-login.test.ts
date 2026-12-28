/** What a start takes of the settings items beside its login (`daemon/harness/parts/launch-settings.ts`). */
import { expect, test } from 'bun:test';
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

test('a key Claude Code asks about and its address do not count beside a login that signs in, whoever is signed in', async () => {
  expect(await inputs(keyed, { place: 'signed-in' })).toEqual({});
  expect(await inputs(keyed, { place: 'nobody' })).toEqual({});
  expect(await inputs(keyed, { place: 'unclear', login: 'mine' })).toEqual({});
  expect(await inputs(keyed, undefined)).toEqual(keyed);
});
