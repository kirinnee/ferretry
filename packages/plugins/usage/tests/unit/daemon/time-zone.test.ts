import { expect, test } from 'bun:test';
import type { CallContext, ConfigPort, ConfigWriteOutcome } from '@ferretry/kernel/contract';
import { deviceTimeZoneHandler } from '../../../daemon/routes/time-zone.ts';
import { USAGE_CONFIG } from '../../../contract/config.ts';
import manifest from '../../../manifest.ts';

function world(kind: 'device' | 'member' | undefined = 'device') {
  const writes: unknown[] = [];
  let zone = 'UTC';
  let outcome: ConfigWriteOutcome = { kind: 'written', etag: 'next', loosened: [] };
  let body = JSON.stringify({ timeZone: 'America/Los_Angeles' });
  const call = {
    request: {
      principal: kind === undefined ? undefined : { kind },
      text: async () => body,
    },
  } as unknown as CallContext;
  const config = {
    file: () => ({
      timeZone: 'UTC',
      reminderTimeZone: zone,
      publicFeed: false,
      budgets: { work: { daily: { hard: 10 } } },
    }),
    write: async (...args: unknown[]) => {
      writes.push(args);
      return outcome;
    },
  } as unknown as Pick<ConfigPort, 'file' | 'write'>;
  return {
    writes,
    call,
    run: () => deviceTimeZoneHandler(config)(call),
    setZone: (value: string) => {
      zone = value;
    },
    setBody: (value: string) => {
      body = value;
    },
    setOutcome: (value: ConfigWriteOutcome) => {
      outcome = value;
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

test('changes exactly reminderTimeZone through the checked patch, preserving the budget zone/feed and held edits', async () => {
  const w = world();
  expect((await w.run()).status).toBe(200);
  expect(w.writes).toEqual([[USAGE_CONFIG, undefined, { patch: { reminderTimeZone: 'America/Los_Angeles' } }]]);
  w.setZone('America/Los_Angeles');
  expect((await w.run()).status).toBe(200);
  expect(w.writes).toHaveLength(1);
});

test.each(['member', undefined] as const)('rejects a %s principal before reading a report', async kind => {
  const w = world(kind);
  w.setBody('not JSON');
  // An absent principal is the host/admin API, not a proved owner device.
  if (kind === undefined) (w.call.request as { principal?: unknown }).principal = undefined;
  expect((await w.run()).status).toBe(403);
  expect(w.writes).toHaveLength(0);
});

test.each([{ timeZone: 'not/a/zone' }, { timeZone: 'UTC', publicFeed: true }, { timeZone: 'UTC', budgets: {} }])(
  'refuses invalid zones or unrelated keys (%j)',
  async body => {
    const w = world();
    w.setBody(JSON.stringify(body));
    await expect(w.run()).rejects.toMatchObject({ status: 400 });
    expect(w.writes).toHaveLength(0);
  },
);

test('says when a checked write failed rather than claiming to have moved the zone', async () => {
  const w = world();
  w.setOutcome({ kind: 'conflict' });
  expect((await w.run()).status).toBe(409);
});
