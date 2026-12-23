import { describe, expect, it } from 'bun:test';
import { fetchAnalytics } from '../../../app/features/analytics/analytics-api.ts';

const callInit = async (run: (client: never) => Promise<unknown>): Promise<{ quiet?: boolean }> => {
  let init: { quiet?: boolean } = {};
  const client = {
    call: async (_route: string, given: { quiet?: boolean }) => {
      init = given;
      throw new Error('stop');
    },
  } as never;
  await run(client).catch(() => undefined);
  return init;
};

describe('usage#0 Insights reads on the page rhythm are quiet', () => {
  it('the overview read never raises an unlock prompt; a person’s own Run may', async () => {
    expect((await callInit(client => fetchAnalytics(client, 'x', 'UTC'))).quiet).toBe(true);
    expect((await callInit(client => fetchAnalytics(client, 'x', 'UTC', undefined, false))).quiet).toBeUndefined();
  });
});
