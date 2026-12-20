import { expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import verbs from '../../../cli/verbs/start.verb.ts';
import { verbContext } from '../../../cli/verbs/context.ts';
import manifest from '../../../manifest.ts';
import { AGENT_ORIGIN } from '../../../contract/index.ts';
import { additivesFixture } from '../daemon/ferrets/additives-fixture.ts';

test('fy new prints runner_unavailable and exits nonzero without starting a ferret', async () => {
  const f = additivesFixture({ empty: true });
  f.ports.machineHold = () => ({ reason: 'disk', holdStarts: true, shedOptional: true });
  const out: string[] = [];
  const errors: string[] = [];
  const ctx = verbContext({
    manifest,
    env: { PWD: '/work', FY_SESSION_ID: 'parent' },
    io: { out: line => out.push(line), err: line => errors.push(line), isTty: false },
    client: {
      call: async () => {
        const result = await f.service.start({ folder: '/work', by: 'ferret' }, AGENT_ORIGIN);
        if (!result.ok) throw new ApiError(503, result.error.reason, result.error.code);
        return { id: result.value } as never;
      },
      subscribe: () => () => {},
    },
  });
  expect(await verbs.build(ctx)['new [words...]']({ args: ['go'], options: { runtime: 'test' } })).not.toBe(0);
  expect(errors.join('')).toContain('The disk is nearly full; try again in a few minutes.');
  expect(out).toEqual([]);
  expect(f.runner.starts).toBe(0);
});
