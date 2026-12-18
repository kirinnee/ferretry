import { expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import { deviceTimeZoneHandler } from '../../../daemon/routes/time-zone.ts';
import manifest from '../../../manifest.ts';

function world(kind: 'device' | 'member' | undefined = 'device') {
  const reports: string[] = [];
  let body = JSON.stringify({ timeZone: 'America/Los_Angeles' });
  const call = {
    request: {
      principal: kind === undefined ? undefined : { kind },
      text: async () => body,
    },
  } as unknown as CallContext;
  return {
    reports,
    call,
    run: () =>
      deviceTimeZoneHandler({
        report: async zone => {
          reports.push(zone);
        },
      })(call),
    setBody: (value: string) => {
      body = value;
    },
  };
}

test('the report is a person fleet.use route, with no additional step-up or configure requirement', () => {
  const route = manifest.actions.routes.find(route => route.key === 'POST /v1/usage/time-zone');
  expect(route).toMatchObject({
    caller: 'person',
    minimum: 'operator',
    capability: { capability: 'fleet', axis: 'use' },
  });
});

test('the handler holds only the reminder-zone store: no config file can be read, written or held by a report', async () => {
  const w = world();
  expect((await w.run()).status).toBe(200);
  expect(w.reports).toEqual(['America/Los_Angeles']);
});

test.each(['member', undefined] as const)('rejects a %s principal before reading a report', async kind => {
  const w = world(kind);
  w.setBody('not JSON');
  // An absent principal is the host/admin API, not a proved owner device (the default argument would make it a device).
  if (kind === undefined) (w.call.request as { principal?: unknown }).principal = undefined;
  expect((await w.run()).status).toBe(403);
  expect(w.reports).toHaveLength(0);
});

test.each([{ timeZone: 'not/a/zone' }, { timeZone: 'UTC', publicFeed: true }, { timeZone: 'UTC', budgets: {} }])(
  'refuses invalid zones or unrelated keys (%j)',
  async body => {
    const w = world();
    w.setBody(JSON.stringify(body));
    await expect(w.run()).rejects.toMatchObject({ status: 400 });
    expect(w.reports).toHaveLength(0);
  },
);
