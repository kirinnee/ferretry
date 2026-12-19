import { describe, expect, test } from 'bun:test';
import { HostToolsViewSchema } from '../../../contract/index.ts';
import { onboardingRoutes } from '../../../daemon/routes/onboarding.ts';
import manifest from '../../../manifest.ts';

describe('GET /v1/onboarding/host-tools', () => {
  test('is a read for any caller with fleet use, and never stored', () => {
    const route = manifest.actions.routes.find(entry => entry.key === 'GET /v1/onboarding/host-tools');
    expect(route).toMatchObject({ minimum: 'operator', caller: 'any', noStore: true });
  });

  test('answers the view the reader gave, as JSON', async () => {
    const view = HostToolsViewSchema.parse({
      platform: 'linux',
      tools: [
        {
          id: 'tmux',
          label: 'tmux',
          state: 'present',
          needed: 'required',
          line: 'tmux is here.',
          found: '/usr/bin/tmux',
        },
      ],
    });
    const routes = onboardingRoutes({} as never, async () => view);
    const answer = await routes['GET /v1/onboarding/host-tools']({} as never);
    expect(answer.status).toBe(200);
    expect(JSON.stringify(answer.body)).toContain('/usr/bin/tmux');
  });
});
